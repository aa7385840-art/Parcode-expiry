"use strict";
/* صلاحيات الباركود — تطبيق مستقل: دخول برقم وباسورد، بيانات كل مستخدم لوحده على Supabase */
const SUPABASE_URL = "https://xaimobycfzzhowyxghsf.supabase.co";
const SUPABASE_KEY = "sb_publishable_M5wLODBQv0DFAvTIL3Ftrg_KH5P9MYr";
const TABLE = "barcode_data";
const LS_KEY = "barcodeApp.data";
const SESSION_KEY = "barcodeApp.session";
const SYNC_META_KEY = "barcodeApp.syncMeta";

const $ = (s) => document.querySelector(s);
function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function uid(){return Date.now().toString(36)+Math.random().toString(36).slice(2,8);}
let toastTimer=null;
function toast(msg){const t=$("#toast");t.textContent=msg;t.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>{t.hidden=true;},2600);}

/* ---------- البيانات ---------- */
function emptyData(){return {products:{},items:[]};}
function normalizeData(d){
  const out=emptyData();
  if(d&&typeof d==="object"){
    if(d.products&&typeof d.products==="object")out.products=d.products;
    if(Array.isArray(d.items))out.items=d.items.filter(i=>i&&i.expiry);
  }
  return out;
}
let DB=(()=>{try{return normalizeData(JSON.parse(localStorage.getItem(LS_KEY)));}catch(e){return emptyData();}})();
function saveLocalOnly(){try{localStorage.setItem(LS_KEY,JSON.stringify(DB));}catch(e){}}
function save(){saveLocalOnly();markDirty();scheduleSync();}

/* ---------- تواريخ ---------- */
function todayStr(){const d=new Date();return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");}
function addDaysStr(days){const d=new Date();d.setDate(d.getDate()+days);return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");}
function daysLeft(expiry){
  const a=new Date(todayStr()+"T00:00:00"),b=new Date(expiry+"T00:00:00");
  return Math.round((b-a)/86400000);
}
function fmtDate(s){const p=String(s).split("-");return p.length===3?p[2]+"/"+p[1]+"/"+p[0]:s;}

/* ---------- Supabase: دخول ومزامنة (نفس نمط برنامج الحمام) ---------- */
let session=(()=>{try{return JSON.parse(localStorage.getItem(SESSION_KEY))||null;}catch(e){return null;}})();
let authMode="login",syncState="offline",syncTimer=null,syncInFlight=false,initialSyncDone=false;
function storeSession(s){session=s;if(s)localStorage.setItem(SESSION_KEY,JSON.stringify(s));else localStorage.removeItem(SESSION_KEY);}
function loadSyncMeta(){try{return JSON.parse(localStorage.getItem(SYNC_META_KEY))||{};}catch(e){return {};}}
function storeSyncMeta(patch){const m=Object.assign(loadSyncMeta(),patch);localStorage.setItem(SYNC_META_KEY,JSON.stringify(m));return m;}
function markDirty(){if(!session||!session.user)return;storeSyncMeta({userId:session.user.id,dirty:true});if(syncState==="synced")setSyncState(navigator.onLine?"pending":"offline");}
function setSyncState(state){
  syncState=state;
  const labels={synced:"محفوظ ✓",syncing:"بيحفظ…",pending:"هيتحفظ لما النت يرجع",offline:"من غير نت — محفوظ على الجهاز"};
  const el=$("#syncStatus");if(el)el.textContent=labels[state]||state;
}
async function sbFetch(path,opts,retry){
  opts=opts||{};
  const headers=Object.assign({"apikey":SUPABASE_KEY,"Content-Type":"application/json"},opts.headers||{});
  if(session&&session.access_token&&!opts.anon)headers["Authorization"]="Bearer "+session.access_token;
  const res=await fetch(SUPABASE_URL+path,{method:opts.method||"GET",headers:headers,body:opts.body?JSON.stringify(opts.body):undefined});
  if(res.status===401&&!retry&&session&&session.refresh_token&&!opts.anon){
    if(await refreshSession())return sbFetch(path,opts,true);
  }
  let data=null;const text=await res.text();
  if(text){try{data=JSON.parse(text);}catch(e){data=text;}}
  if(!res.ok){
    const msg=(data&&(data.msg||data.message||data.error_description||data.error))||("HTTP "+res.status);
    const err=new Error(msg);err.status=res.status;throw err;
  }
  return data;
}
function sessionFromAuthResponse(data){
  if(!data)return null;
  const src=data.access_token?data:data.session;
  if(!src||!src.access_token)return null;
  const u=data.user||src.user;
  return {access_token:src.access_token,refresh_token:src.refresh_token,
    expires_at:src.expires_at||(Math.floor(Date.now()/1000)+(src.expires_in||3600)),
    user:u?{id:u.id,email:u.email}:null};
}
async function refreshSession(){
  if(!session||!session.refresh_token)return false;
  try{
    const data=await sbFetch("/auth/v1/token?grant_type=refresh_token",{method:"POST",anon:true,body:{refresh_token:session.refresh_token}},true);
    const s=sessionFromAuthResponse(data);if(!s)return false;
    if(!s.user&&session.user)s.user=session.user;
    storeSession(s);return true;
  }catch(e){storeSession(null);return false;}
}
async function ensureFreshSession(){
  if(!session)return false;
  const now=Math.floor(Date.now()/1000);
  if(session.expires_at&&session.expires_at-now<60){
    if(!navigator.onLine)return true;
    return refreshSession();
  }
  return true;
}
async function fetchServerRow(){
  const rows=await sbFetch("/rest/v1/"+TABLE+"?user_id=eq."+encodeURIComponent(session.user.id)+"&select=data,updated_at");
  return Array.isArray(rows)&&rows.length?rows[0]:null;
}
async function pushToServer(){
  const updatedAt=new Date().toISOString();
  await sbFetch("/rest/v1/"+TABLE+"?on_conflict=user_id",{
    method:"POST",headers:{"Prefer":"resolution=merge-duplicates,return=minimal"},
    body:[{user_id:session.user.id,data:DB,updated_at:updatedAt}]});
  storeSyncMeta({userId:session.user.id,dirty:false,serverUpdatedAt:updatedAt});
}
function scheduleSync(){if(!session||!initialSyncDone)return;clearTimeout(syncTimer);syncTimer=setTimeout(()=>syncNow(),900);}
async function syncNow(){
  if(!session||syncInFlight)return;
  if(!navigator.onLine){setSyncState("offline");return;}
  syncInFlight=true;setSyncState("syncing");
  try{
    if(!(await ensureFreshSession())||!session)throw new Error("session-expired");
    const meta=loadSyncMeta();
    if(meta.dirty&&meta.userId===session.user.id)await pushToServer();
    setSyncState("synced");
  }catch(e){setSyncState(navigator.onLine?"pending":"offline");}
  finally{syncInFlight=false;}
}
async function initialSync(){
  initialSyncDone=false;
  if(!navigator.onLine){setSyncState("offline");initialSyncDone=true;return;}
  setSyncState("syncing");
  try{
    if(!(await ensureFreshSession())||!session)throw new Error("session-expired");
    const meta=loadSyncMeta();
    const row=await fetchServerRow();
    if(row&&row.data){
      const localNewer=meta.dirty&&meta.userId===session.user.id&&meta.serverUpdatedAt===row.updated_at;
      if(localNewer){await pushToServer();}
      else{DB=normalizeData(row.data);saveLocalOnly();storeSyncMeta({userId:session.user.id,dirty:false,serverUpdatedAt:row.updated_at});}
    }else{await pushToServer();}
    setSyncState("synced");
  }catch(e){setSyncState(navigator.onLine?"pending":"offline");}
  finally{
    initialSyncDone=true;
    const meta=loadSyncMeta();
    if(meta.dirty&&navigator.onLine)scheduleSync();
  }
}

/* الرقم يتحول داخليًا لإيميل ثابت */
function phoneToEmail(phone){
  const digits=String(phone).replace(/[٠-٩]/g,c=>"٠١٢٣٤٥٦٧٨٩".indexOf(c)).replace(/\D/g,"");
  return {digits:digits,email:"n"+digits+"@barcode.app"};
}
function authErrorArabic(err){
  const m=String((err&&err.message)||err||"");
  if(/invalid login credentials/i.test(m))return "الرقم أو الباسورد غلط، جرّب تاني. لو أول مرة دوس «أول مرة؟ اعمل حساب».";
  if(/already registered|already exists/i.test(m))return "الرقم ده عنده حساب أصلًا، ادخل بالباسورد بتاعك.";
  if(/password/i.test(m)&&/(short|weak|least)/i.test(m))return "الباسورد قصير، اعمله 6 حروف على الأقل.";
  if(/failed to fetch|network/i.test(m))return "مفيش نت، وصّل الإنترنت وجرّب تاني.";
  if(/rate|too many/i.test(m))return "محاولات كتير، استنى شوية وجرّب تاني.";
  return "حصلت مشكلة: "+m;
}
function setAuthMode(mode){
  authMode=mode;const signup=mode==="signup";
  $("#passwordConfirmWrap").hidden=!signup;
  $("#passwordInput").autocomplete=signup?"new-password":"current-password";
  $("#authSubmit").textContent=signup?"اعمل الحساب وادخل":"دخول";
  $("#authToggle").textContent=signup?"عندي حساب — دخول":"أول مرة؟ اعمل حساب";
  $("#authHint").textContent=signup
    ?"اعمل حساب برقم موبايلك وباسورد من اختيارك، وأصنافك هتتحفظ ليك لوحدك."
    :"ادخل برقم موبايلك والباسورد بتاعك، وأصنافك هتلاقيها محفوظة.";
  $("#authError").textContent="";
}
function setupAuth(){
  setAuthMode("login");
  $("#authToggle").addEventListener("click",()=>setAuthMode(authMode==="login"?"signup":"login"));
  $("#authForm").addEventListener("submit",async(e)=>{
    e.preventDefault();
    const err=$("#authError");err.textContent="";
    const {digits,email}=phoneToEmail($("#phoneInput").value);
    const password=$("#passwordInput").value;
    if(digits.length<8){err.textContent="اكتب رقم موبايل صح.";return;}
    if(password.length<6){err.textContent="الباسورد لازم 6 حروف على الأقل.";return;}
    if(authMode==="signup"&&password!==$("#passwordConfirm").value){err.textContent="الباسوردين مش زي بعض، جرّب تاني.";return;}
    const btn=$("#authSubmit");btn.disabled=true;btn.textContent="استنى شوية…";
    try{
      const data=authMode==="signup"
        ?await sbFetch("/auth/v1/signup",{method:"POST",anon:true,body:{email:email,password:password}})
        :await sbFetch("/auth/v1/token?grant_type=password",{method:"POST",anon:true,body:{email:email,password:password}});
      const s=sessionFromAuthResponse(data);
      if(!s){err.textContent="اتعمل الحساب، دوس دخول بنفس الرقم والباسورد.";setAuthMode("login");return;}
      /* مستخدم مختلف عن اللي بياناته على الجهاز؟ ابدأ فاضي لحد ما تيجي بياناته من السيرفر */
      const meta=loadSyncMeta();
      if(meta.userId&&s.user&&meta.userId!==s.user.id){DB=emptyData();saveLocalOnly();storeSyncMeta({userId:s.user.id,dirty:false,serverUpdatedAt:null});}
      storeSession(s);
      await enterApp();
    }catch(ex){err.textContent=authErrorArabic(ex);}
    finally{btn.disabled=false;btn.textContent=authMode==="signup"?"اعمل الحساب وادخل":"دخول";}
  });
  $("#logoutBtn").addEventListener("click",async()=>{
    if(session&&navigator.onLine){try{await sbFetch("/auth/v1/logout",{method:"POST",body:{}});}catch(e){}}
    storeSession(null);initialSyncDone=false;
    DB=emptyData();saveLocalOnly();
    showAuthScreen();
    $("#passwordInput").value="";$("#passwordConfirm").value="";
    setAuthMode("login");
  });
  window.addEventListener("online",()=>{if(session)syncNow();});
  window.addEventListener("offline",()=>setSyncState("offline"));
}
function showAuthScreen(){
  document.documentElement.classList.remove("logged-in");
  document.documentElement.classList.add("logged-out");
  $("#authScreen").hidden=false;$("#app").hidden=true;
}
async function enterApp(){
  document.documentElement.classList.remove("logged-out");
  document.documentElement.classList.add("logged-in");
  $("#authScreen").hidden=true;$("#app").hidden=false;
  $("#passwordInput").value="";$("#passwordConfirm").value="";$("#authError").textContent="";
  render();
  try{await initialSync();}catch(e){}
  render();
}

/* ---------- العرض ---------- */
function itemState(it){
  const d=daysLeft(it.expiry);
  if(d<0)return{cls:"expired",badge:"منتهي من "+Math.abs(d)+(Math.abs(d)===1?" يوم":" أيام")};
  if(d===0)return{cls:"expired",badge:"بينتهي النهاردة!"};
  if(d<=2)return{cls:"soon",badge:"فاضل "+d+(d===1?" يوم":" يومين")+" بس"};
  return{cls:"ok",badge:"فاضل "+d+" يوم"};
}
function render(){
  const q=($("#searchInput").value||"").trim();
  const items=DB.items.slice().sort((a,b)=>a.expiry<b.expiry?-1:a.expiry>b.expiry?1:0)
    .filter(it=>!q||it.name.includes(q)||String(it.barcode||"").includes(q));
  const soon=DB.items.filter(it=>{const d=daysLeft(it.expiry);return d>=0&&d<=2;});
  const expired=DB.items.filter(it=>daysLeft(it.expiry)<0);
  const box=$("#alertBox");
  if(expired.length||soon.length){
    box.hidden=false;
    box.className="alert-box "+(expired.length?"bad":"warn");
    let txt="";
    if(soon.length)txt+="⚠️ "+soon.length+" صنف قرب ينتهي (يومين أو أقل): "+soon.map(i=>esc(i.name)).join("، ");
    if(expired.length)txt+=(txt?"<br>":"")+"⛔ "+expired.length+" صنف منتهي: "+expired.map(i=>esc(i.name)).join("، ");
    box.innerHTML=txt;
  }else box.hidden=true;
  $("#emptyMsg").hidden=DB.items.length>0;
  $("#itemsList").innerHTML=items.map(it=>{
    const st=itemState(it);
    return '<div class="item '+st.cls+'"><div class="info">'
      +'<div class="name">'+esc(it.name)+'</div>'
      +'<div class="meta">بينتهي '+fmtDate(it.expiry)+' • الكمية '+esc(it.qty)
      +(it.barcode?' • <span dir="ltr">'+esc(it.barcode)+'</span>':"")+'</div>'
      +'<span class="badge '+st.cls+'">'+st.badge+'</span></div>'
      +'<div class="actions"><button class="icon-btn" data-edit="'+it.id+'">✏️ تعديل</button>'
      +'<button class="icon-btn" data-del="'+it.id+'">🗑️ مسح</button></div></div>';
  }).join("")||(DB.items.length?'<p class="muted center">مفيش صنف بالاسم ده.</p>':"");
  document.querySelectorAll("[data-edit]").forEach(b=>b.addEventListener("click",()=>openItemForm(null,b.dataset.edit)));
  document.querySelectorAll("[data-del]").forEach(b=>b.addEventListener("click",()=>{
    const it=DB.items.find(i=>i.id===b.dataset.del);
    if(it&&confirm("تمسح «"+it.name+"»؟")){
      DB.items=DB.items.filter(i=>i.id!==it.id);save();render();toast("اتمسح");
    }
  }));
}

/* ---------- نموذج الصنف ---------- */
let formBarcode="",editingId=null,qty=1;
function setQty(v){qty=Math.max(1,Math.min(9999,v));$("#qtyVal").textContent=qty;}
function openItemForm(barcode,editId){
  editingId=editId||null;
  const it=editId?DB.items.find(i=>i.id===editId):null;
  formBarcode=it?(it.barcode||""):(barcode||"");
  $("#itemTitle").textContent=it?"تعديل صنف":"صنف جديد";
  $("#itemBarcode").textContent=formBarcode||"من غير باركود";
  $("#itemName").value=it?it.name:((formBarcode&&DB.products[formBarcode])||"");
  $("#itemExpiry").value=it?it.expiry:"";
  setQty(it?Number(it.qty)||1:1);
  $("#itemError").textContent="";$("#ocrMsg").textContent="";
  $("#saveNextBtn").hidden=!!it;
  $("#itemOverlay").hidden=false;
  if(!$("#itemName").value)setTimeout(()=>$("#itemName").focus(),80);
}
function closeItemForm(){$("#itemOverlay").hidden=true;}
function saveItem(next){
  const name=$("#itemName").value.trim();
  const expiry=$("#itemExpiry").value;
  if(!name){$("#itemError").textContent="اكتب اسم الصنف.";return false;}
  if(!expiry){$("#itemError").textContent="اختار تاريخ الانتهاء.";return false;}
  if(formBarcode)DB.products[formBarcode]=name;
  if(editingId){
    const it=DB.items.find(i=>i.id===editingId);
    if(it){it.name=name;it.expiry=expiry;it.qty=qty;}
  }else{
    DB.items.push({id:uid(),barcode:formBarcode,name:name,expiry:expiry,qty:qty,createdAt:new Date().toISOString()});
  }
  save();render();closeItemForm();
  toast("اتحفظ ✓ "+name);
  if(next&&!editingId)startScan();
  return true;
}
function setupItemForm(){
  $("#qtyPlus").addEventListener("click",()=>setQty(qty+1));
  $("#qtyMinus").addEventListener("click",()=>setQty(qty-1));
  document.querySelectorAll(".chip[data-days]").forEach(c=>c.addEventListener("click",()=>{
    $("#itemExpiry").value=addDaysStr(Number(c.dataset.days));
  }));
  $("#saveBtn").addEventListener("click",()=>saveItem(false));
  $("#saveNextBtn").addEventListener("click",()=>saveItem(true));
  $("#itemCancel").addEventListener("click",closeItemForm);
  $("#manualBtn").addEventListener("click",()=>{
    const code=prompt("اكتب رقم الباركود:");
    if(code&&code.trim())openItemForm(code.trim());
  });
  $("#searchInput").addEventListener("input",render);
  $("#ocrBtn").addEventListener("click",()=>$("#ocrFile").click());
  $("#ocrFile").addEventListener("change",async(e)=>{
    const file=e.target.files&&e.target.files[0];
    e.target.value="";
    if(!file)return;
    $("#ocrMsg").textContent="بيقرأ التاريخ من الصورة… استنى شوية.";
    try{
      const date=await ocrExpiryDate(file);
      if(date){$("#itemExpiry").value=date;$("#ocrMsg").textContent="لقينا تاريخ "+fmtDate(date)+" — راجعه قبل الحفظ.";}
      else $("#ocrMsg").textContent="ما قدرناش نقرأ التاريخ من الصورة، اكتبه بإيدك.";
    }catch(err){$("#ocrMsg").textContent="قراءة الصورة ما اشتغلتش، اكتب التاريخ بإيدك.";}
  });
}
/* OCR خفيف: Tesseract من CDN عند الحاجة بس، من غير وعد بنتيجة */
let tesseractPromise=null;
function loadTesseract(){
  if(window.Tesseract)return Promise.resolve();
  if(!tesseractPromise)tesseractPromise=new Promise((resolve,reject)=>{
    const s=document.createElement("script");
    s.src="https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
    s.onload=resolve;s.onerror=reject;document.head.appendChild(s);
  });
  return tesseractPromise;
}
async function ocrExpiryDate(file){
  await loadTesseract();
  const {data}=await window.Tesseract.recognize(file,"eng");
  const text=(data&&data.text)||"";
  const dates=[];
  const re=/(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/g;let m;
  while((m=re.exec(text))){
    let d=+m[1],mo=+m[2],y=+m[3];
    if(y<100)y+=2000;
    if(mo>12&&d<=12){const t=d;d=mo;mo=t;}
    if(d>=1&&d<=31&&mo>=1&&mo<=12&&y>=2024&&y<=2040)
      dates.push(y+"-"+String(mo).padStart(2,"0")+"-"+String(d).padStart(2,"0"));
  }
  const re2=/(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})/g;
  while((m=re2.exec(text))){
    const y=+m[1],mo=+m[2],d=+m[3];
    if(d>=1&&d<=31&&mo>=1&&mo<=12&&y>=2024&&y<=2040)
      dates.push(y+"-"+String(mo).padStart(2,"0")+"-"+String(d).padStart(2,"0"));
  }
  if(!dates.length)return null;
  dates.sort();
  const future=dates.filter(d=>d>=todayStr());
  return future.length?future[future.length-1]:dates[dates.length-1];
}

/* ---------- مسح الباركود بالكاميرا ---------- */
let scanStream=null,scanRaf=null,zxingReader=null,scanning=false;
function stopScan(){
  scanning=false;
  if(scanRaf)cancelAnimationFrame(scanRaf);scanRaf=null;
  if(zxingReader){try{zxingReader.reset();}catch(e){}zxingReader=null;}
  if(scanStream){scanStream.getTracks().forEach(t=>t.stop());scanStream=null;}
  $("#scanVideo").srcObject=null;
  $("#scanOverlay").hidden=true;
}
function onScanned(code){
  stopScan();
  if(navigator.vibrate)navigator.vibrate(120);
  openItemForm(String(code).trim());
}
let zxingPromise=null;
function loadZXing(){
  if(window.ZXing)return Promise.resolve();
  if(!zxingPromise)zxingPromise=new Promise((resolve,reject)=>{
    const s=document.createElement("script");
    s.src="https://unpkg.com/@zxing/library@0.21.3/umd/index.min.js";
    s.onload=resolve;s.onerror=reject;document.head.appendChild(s);
  });
  return zxingPromise;
}
async function startScan(){
  $("#scanOverlay").hidden=false;
  const msg=$("#scanMsg");msg.textContent="بيفتح الكاميرا… اسمح للكاميرا لو طلب.";
  const video=$("#scanVideo");
  scanning=true;
  try{
    scanStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:"environment"},audio:false});
  }catch(e){
    msg.textContent="الكاميرا ما فتحتش. اسمح للكاميرا من إعدادات المتصفح، أو اكتب الباركود بإيدك.";
    return;
  }
  video.srcObject=scanStream;
  try{await video.play();}catch(e){}
  msg.textContent="قرّب الباركود من الكاميرا…";
  if("BarcodeDetector" in window){
    try{
      const detector=new window.BarcodeDetector({formats:["ean_13","ean_8","upc_a","upc_e","code_128","code_39","qr_code"]});
      const tick=async()=>{
        if(!scanning)return;
        try{
          const codes=await detector.detect(video);
          if(codes&&codes.length&&codes[0].rawValue){onScanned(codes[0].rawValue);return;}
        }catch(e){}
        scanRaf=requestAnimationFrame(tick);
      };
      tick();return;
    }catch(e){/* كمّل على ZXing */}
  }
  try{
    await loadZXing();
    zxingReader=new window.ZXing.BrowserMultiFormatReader();
    zxingReader.decodeFromVideoElement(video,(result)=>{
      if(result&&scanning)onScanned(result.getText());
    });
  }catch(e){
    msg.textContent="المسح ما اشتغلش على المتصفح ده، اكتب الباركود بإيدك.";
  }
}
function setupScan(){
  $("#scanBtn").addEventListener("click",startScan);
  $("#scanCancel").addEventListener("click",stopScan);
}

/* ---------- تثبيت التطبيق ---------- */
function setupInstall(){
  const bar=$("#installBar"),btn=$("#installBtn"),close=$("#installClose"),hint=$("#installHint");
  const DISMISS_KEY="barcodeApp.installDismissed";
  let deferred=null;
  const standalone=window.matchMedia("(display-mode: standalone)").matches||window.navigator.standalone===true;
  const isIOS=/iphone|ipad|ipod/i.test(navigator.userAgent);
  let dismissed=false;
  try{dismissed=localStorage.getItem(DISMISS_KEY)==="1";}catch(e){}
  function hide(){bar.hidden=true;}
  function dismiss(){hide();try{localStorage.setItem(DISMISS_KEY,"1");}catch(e){}}
  close.addEventListener("click",dismiss);
  if(standalone||dismissed)return;
  window.addEventListener("beforeinstallprompt",(e)=>{
    e.preventDefault();deferred=e;bar.hidden=false;
  });
  window.addEventListener("appinstalled",dismiss);
  btn.addEventListener("click",async()=>{
    if(!deferred){hide();return;}
    deferred.prompt();
    try{const choice=await deferred.userChoice;if(choice&&choice.outcome==="accepted")dismiss();else hide();}
    catch(e){hide();}
    deferred=null;
  });
  if(isIOS){
    hint.textContent="ثبّت التطبيق: دوس زر المشاركة في سفاري، وبعدين «إضافة إلى الشاشة الرئيسية».";
    btn.style.display="none";
    setTimeout(()=>{bar.hidden=false;},800);
  }
}

/* ---------- البداية ---------- */
document.addEventListener("DOMContentLoaded",()=>{
  setupAuth();setupItemForm();setupScan();setupInstall();
  if("serviceWorker" in navigator){
    window.addEventListener("load",()=>navigator.serviceWorker.register("sw.js").catch(()=>{}));
  }
  if(session&&session.refresh_token)enterApp();
  else showAuthScreen();
});
