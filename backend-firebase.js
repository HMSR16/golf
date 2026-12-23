// 公開版のデータ保存先（Firebase）。アプリ本体（index.html）はこのファイルの B.○○ を通して共有データを読み書きする。
(function(){
  const cfg={
    apiKey:"AIzaSyDBBGf3wkvY0zmngDWEZ-gYV75_vQO9VG0",
    authDomain:"vegas-golf-c8417.firebaseapp.com",
    projectId:"vegas-golf-c8417",
    storageBucket:"vegas-golf-c8417.firebasestorage.app",
    messagingSenderId:"972688979101",
    appId:"1:972688979101:web:260e0267535104c0389074"
  };
  if(!window.firebase){return;} // 読み込めなかった時は、試し用の仕組みで動く
  firebase.initializeApp(cfg);
  const db=firebase.firestore(), auth=firebase.auth(), FV=firebase.firestore.FieldValue, TS=firebase.firestore.Timestamp;
  try{db.enablePersistence({synchronizeTabs:true}).catch(()=>{});}catch(e){} // 電波がない時も最後に読んだ内容を表示・入力はあとで送る
  const H=18;
  const evRef=code=>db.collection('events').doc(code);
  const endOf=date=>new Date(date+'T00:00:00').getTime()+48*3600*1000;
  const grp=(g,p)=>Object.keys(g||{}).find(k=>g[k].members.includes(p))||null;
  const isDenied=e=>e&&(e.code==='permission-denied'||e.code==='firestore/permission-denied');

  window.VEGAS_BACKEND={name:'firebase',
    // イベント（ID）の内容とスコアを見張って、変わるたびに cb を呼ぶ
    watch(code,cb){let ev=null; const sc={}, gs={}, ms={};
      const u1=evRef(code).onSnapshot(s=>{
        if(!s.exists){ if(s.metadata.fromCache) return; cb(null); return; } const d=s.data(); // 電波がなく手元にもない時は、届くまで待つ
        if(d.expireAt&&d.expireAt.toMillis()<Date.now()){cb(null);return;}
        ev={code,date:d.date,name:d.name||'',course:d.course||'',pars:d.pars,players:d.players,groups:d.groups||{},scores:sc,gstate:gs,matches:ms}; cb(ev);
      },()=>cb(null));
      const u2=evRef(code).collection('scores').onSnapshot(q=>{
        q.docChanges().forEach(ch=>{const m=(ch.doc.data()||{}).s||{}; sc[ch.doc.id]=Array.from({length:H},(_,i)=>m[i]??null);});
        if(ev){ev.scores=sc; cb(ev);}
      },()=>{});
      // 組の中で共有する設定（ラスベガスの設定・ニアピン・持ち越しなど）
      const u3=evRef(code).collection('gstate').onSnapshot(q=>{
        q.docChanges().forEach(ch=>{if(ch.type==='removed') delete gs[ch.doc.id]; else gs[ch.doc.id]=ch.doc.data()||{};});
        if(ev){ev.gstate=gs; cb(ev);}
      },()=>{});
      // マッチプレー・ピンポンパンの共有（2人のIDの組ごと）
      const u4=evRef(code).collection('matches').onSnapshot(q=>{
        q.docChanges().forEach(ch=>{if(ch.type==='removed') delete ms[ch.doc.id]; else ms[ch.doc.id]=ch.doc.data()||{};});
        if(ev){ev.matches=ms; cb(ev);}
      },()=>{});
      return ()=>{u1();u2();u3();u4();};},
    setMatch(code,key,patch){return evRef(code).collection('matches').doc(key).set(patch,{merge:true});},
    setGroupState(code,gid,patch){return evRef(code).collection('gstate').doc(String(gid)).set(patch,{merge:true});},
    // IDを発行（4桁の数字。使われていない番号を選ぶ）
    async createEvent(d){const exp=TS.fromMillis(endOf(d.date));
      // 発行できるのはメールアドレス（またはGoogle）で登録した人だけ。発行した人だけがあとで直せるように記録する
      if(!auth.currentUser||auth.currentUser.isAnonymous) throw new Error('need-login');
      const owner=auth.currentUser.uid;
      for(let n=0;n<15;n++){const code=String(1000+Math.floor(Math.random()*9000)), ref=evRef(code);
        try{
          const ok=await db.runTransaction(async t=>{const s=await t.get(ref); if(s.exists) return false;
            t.set(ref,{code,date:d.date,name:d.name,course:d.course,pars:d.pars.slice(),
              players:d.players.map((nm,j)=>typeof nm==='string'?{id:'p'+(j+1),name:nm}:{id:'p'+(j+1),name:nm.name,...(nm.start==='in'?{start:'in'}:{})}),groups:{},owner,expireAt:exp,createdAt:FV.serverTimestamp()}); return true;});
          if(ok) return code;
        }catch(e){ if(isDenied(e)){ try{await ref.delete();}catch(e2){} continue; } throw e; } // 期限切れの古いIDなら消して別の番号へ
      }
      throw new Error('no-code');},
    setScore(code,pid,i,v){return evRef(code).collection('scores').doc(pid).set({s:{[i]:v}},{merge:true});},
    // 組を作る（すでに選ばれている人がいないか、送る直前に確かめる）
    createGroup(code,me,picks){const ref=evRef(code);
      return db.runTransaction(async t=>{const s=await t.get(ref); if(!s.exists) return {missing:true}; const g=s.data().groups||{};
        if(grp(g,me)) return {already:grp(g,me)}; const taken=picks.filter(p=>grp(g,p)); if(taken.length) return {taken};
        const gid=String(Math.max(0,...Object.keys(g).map(Number))+1);
        t.update(ref,{['groups.'+gid]:{by:me,members:[me,...picks]}}); return {gid};});},
    removeFromGroup(code,pid){const ref=evRef(code);
      return db.runTransaction(async t=>{const s=await t.get(ref); if(!s.exists) return; const g=s.data().groups||{}, k=grp(g,pid); if(!k) return;
        const m=g[k].members.filter(x=>x!==pid);
        t.update(ref,m.length?{['groups.'+k+'.members']:m}:{['groups.'+k]:FV.delete()});});},
    // 主催者がイベントを削除する（スコア→イベントの順に消す）
    async deleteEvent(code){const ref=evRef(code);
      const q=await ref.collection('scores').get(); for(const d of q.docs){await d.ref.delete();}
      try{const g=await ref.collection('gstate').get(); for(const d of g.docs){await d.ref.delete();}}catch(e){}
      try{const g=await ref.collection('matches').get(); for(const d of g.docs){await d.ref.delete();}}catch(e){}
      await ref.delete();},
    // 期限が過ぎたイベントのデータを消す（発行した人のスマホで行う）
    async cleanup(code){const ref=evRef(code);
      for(let j=1;j<=60;j++){try{await ref.collection('scores').doc('p'+j).delete();}catch(e){}}
      for(let j=1;j<=20;j++){try{await ref.collection('gstate').doc(String(j)).delete();}catch(e){}}
      try{await ref.delete();}catch(e){}},
    // 主催者が組を決める（ほかの組に入っていた人は、その組から移す）
    setGroup(code,gid,members){const ref=evRef(code);
      return db.runTransaction(async t=>{const s=await t.get(ref); const g=Object.assign({},s.data().groups||{});
        for(const k of Object.keys(g)){if(k!==gid){const m=g[k].members.filter(x=>!members.includes(x)); if(m.length) g[k]={by:g[k].by,members:m}; else delete g[k];}}
        if(members.length) g[gid]={by:'org',members:members.slice()}; else delete g[gid];
        t.update(ref,{groups:g});});},
    // 主催者による修正（発行した人だけ。ルールでも確かめる）
    editPars(code,pars){return evRef(code).update({pars:pars.slice()});},
    renamePlayer(code,pid,name){const ref=evRef(code);
      return db.runTransaction(async t=>{const s=await t.get(ref); const ps=s.data().players.map(x=>x.id===pid?{...x,name}:x); t.update(ref,{players:ps});});},
    addPlayer(code,name,start){const ref=evRef(code);
      return db.runTransaction(async t=>{const s=await t.get(ref); const ps=s.data().players; if(ps.length>=40) throw new Error('max');
        const id='p'+(Math.max(0,...ps.map(x=>+x.id.slice(1)))+1); t.update(ref,{players:ps.concat([{id,name,...(start==='in'?{start:'in'}:{})}])});});},
    async removePlayer(code,pid){const ref=evRef(code);
      await db.runTransaction(async t=>{const s=await t.get(ref); const d=s.data(), g=d.groups||{}, k=grp(g,pid);
        const up={players:d.players.filter(x=>x.id!==pid)};
        if(k){const m=g[k].members.filter(x=>x!==pid); if(m.length) up['groups.'+k+'.members']=m; else up['groups.'+k]=FV.delete();}
        t.update(ref,up);});
      try{await ref.collection('scores').doc(pid).delete();}catch(e){}},
    auth:{instant:false,
      onChange(cb){auth.onAuthStateChanged(u=>cb(u&&!u.isAnonymous?{uid:u.uid,label:u.email||u.displayName||'登録済み'}:null));},
      isLink(link){try{return auth.isSignInWithEmailLink(link);}catch(e){return false;}},
      sendLink(email){try{localStorage.setItem('vegas-mail',email);}catch(e){}
        return auth.sendSignInLinkToEmail(email,{url:location.origin+location.pathname,handleCodeInApp:true});},
      async completeLink(email,link){const u=auth.currentUser;
        if(u&&u.isAnonymous){try{return await u.linkWithCredential(firebase.auth.EmailAuthProvider.credentialWithLink(email,link));}catch(e){ if(e&&e.code==='auth/invalid-action-code') throw e; }}
        return auth.signInWithEmailLink(email,link);},
      async google(){const pr=new firebase.auth.GoogleAuthProvider(), u=auth.currentUser;
        if(u&&u.isAnonymous){try{return await u.linkWithPopup(pr);}catch(e){ if(e&&e.credential) return auth.signInWithCredential(e.credential); if(e&&/popup/.test(e.code||'')) throw e; }}
        return auth.signInWithPopup(pr);},
      async deleteAccount(uid){const u=auth.currentUser; if(!u) return {ok:false};
        const q=await db.collection('users').doc(u.uid).collection('rounds').get();
        for(const d of q.docs){await d.ref.delete();}
        try{await u.delete(); return {ok:true};}
        catch(e){ if(e&&e.code==='auth/requires-recent-login'){await auth.signOut(); return {relogin:true};} throw e; }}},
    history:{
      watch(uid,cb){return db.collection('users').doc(uid).collection('rounds').onSnapshot(q=>cb(q.docs.map(d=>d.data())),()=>cb([]));},
      save(uid,rec){return db.collection('users').doc(uid).collection('rounds').doc(rec.id).set(rec);},
      del(uid,id){return db.collection('users').doc(uid).collection('rounds').doc(id).delete();}}
  };
})();
