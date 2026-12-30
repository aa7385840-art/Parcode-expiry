"use strict";
/* صلاحيات الباركود — تطبيق مستقل: دخول برقم وباسورد، بيانات كل مستخدم لوحده على Supabase */
const APP_VERSION = 6;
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
const STATUS_LABELS={expiry:"قرب ينتهي",spoil:"قرب يفسد",problem:"فيه مشكلة"};
function normalizeData(d){
  const out=emptyData();
  if(d&&typeof d==="object"){
    if(d.products&&typeof d.products==="object")out.products=d.products;
    if(Array.isArray(d.items))out.items=d.items.filter(i=>i&&i.name).map(i=>({
      id:i.id||uid(),barcode:i.barcode||"",name:i.name,expiry:i.expiry||"",
      qty:Number(i.qty)||1,status:STATUS_LABELS[i.status]?i.status:"expiry",
      note:i.note||"",removedAt:i.removedAt||null,createdAt:i.createdAt||null
    }));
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
  if(!expiry)return null;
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
  if(it.status==="problem")return{cls:"expired",badge:"فيه مشكلة"+(it.note?": "+it.note:"")};
  if(it.status==="spoil")return{cls:"expired",badge:"قرب يفسد"+(it.note?": "+it.note:"")};
  if(d===null)return{cls:"ok",badge:STATUS_LABELS[it.status]||""};
  if(d<0)return{cls:"expired",badge:"منتهي من "+Math.abs(d)+(Math.abs(d)===1?" يوم":" أيام")};
  if(d===0)return{cls:"expired",badge:"بينتهي النهاردة!"};
  if(d<=2)return{cls:"soon",badge:"فاضل "+d+(d===1?" يوم":" يومين")+" بس"};
  return{cls:"ok",badge:"فاضل "+d+" يوم"};
}
/* الصنف يخرج النهاردة لو انتهى، أو فاضل يومين أو أقل، أو فيه مشكلة، أو قرب يفسد */
function isTodayTask(it){
  if(it.removedAt)return false;
  if(it.status==="problem"||it.status==="spoil")return true;
  const d=daysLeft(it.expiry);
  return d!==null&&d<=2;
}
function taskReason(it){
  const d=daysLeft(it.expiry);
  if(it.status==="problem")return "فيه مشكلة"+(it.note?" — "+it.note:"");
  if(it.status==="spoil")return "قرب يفسد"+(it.note?" — "+it.note:"");
  if(d!==null&&d<0)return "منتهي من "+Math.abs(d)+(Math.abs(d)===1?" يوم":" أيام");
  if(d===0)return "بينتهي النهاردة";
  return "فاضل "+d+(d===1?" يوم":" يومين")+" على الانتهاء";
}
function markRemoved(it){
  if(confirm("خرّجت «"+it.name+"» خلاص؟")){
    it.removedAt=todayStr();save();render();toast("تمام، خرج ✓ "+it.name);
  }
}
function render(){
  const q=($("#searchInput").value||"").trim();
  const active=DB.items.filter(it=>!it.removedAt);
  const removed=DB.items.filter(it=>it.removedAt)
    .sort((a,b)=>a.removedAt<b.removedAt?1:-1);
  /* مهام اليوم */
  const tasks=active.filter(isTodayTask)
    .sort((a,b)=>(a.expiry||"9999")<(b.expiry||"9999")?-1:1);
  $("#todayList").innerHTML=tasks.length?tasks.map(it=>
    '<div class="task"><div class="info">'
    +'<div class="name">تخرج: '+esc(it.name)+'</div>'
    +'<div class="meta">'+esc(taskReason(it))
    +(it.expiry?' • بينتهي '+fmtDate(it.expiry):"")
    +' • الكمية '+esc(it.qty)+'</div></div>'
    +'<button class="btn primary out-btn" data-out="'+it.id+'">تم إخراجها ✓</button></div>'
  ).join(""):'<p class="today-empty">مفيش حاجة تخرج النهاردة ✓</p>';
  /* الأصناف المسجلة */
  const items=active.slice()
    .sort((a,b)=>(a.expiry||"9999")<(b.expiry||"9999")?-1:(a.expiry||"9999")>(b.expiry||"9999")?1:0)
    .filter(it=>!q||it.name.includes(q)||String(it.barcode||"").includes(q));
  $("#emptyMsg").hidden=active.length>0;
  $("#itemsList").innerHTML=items.map(it=>{
    const st=itemState(it);
    return '<div class="item '+st.cls+'"><div class="info">'
      +'<div class="name">'+esc(it.name)+'</div>'
      +'<div class="meta">'+(it.expiry?'بينتهي '+fmtDate(it.expiry)+' • ':"")+'الكمية '+esc(it.qty)
      +(it.barcode?' • <span dir="ltr">'+esc(it.barcode)+'</span>':"")
      +(it.note&&it.status==="expiry"?' • '+esc(it.note):"")+'</div>'
      +'<span class="badge '+st.cls+'">'+esc(st.badge)+'</span></div>'
      +'<div class="actions"><button class="icon-btn out" data-out="'+it.id+'">تم إخراجها ✓</button>'
      +'<button class="icon-btn" data-edit="'+it.id+'">✏️ تعديل</button>'
      +'<button class="icon-btn" data-del="'+it.id+'">🗑️ مسح</button></div></div>';
  }).join("")||(active.length?'<p class="muted center">مفيش صنف بالاسم ده.</p>':"");
  /* اللي خرج */
  $("#removedBox").hidden=!removed.length;
  $("#removedList").innerHTML=removed.map(it=>
    '<div class="item removed"><div class="info">'
    +'<div class="name">'+esc(it.name)+'</div>'
    +'<div class="meta">خرج يوم '+fmtDate(it.removedAt)+' • الكمية '+esc(it.qty)+'</div></div>'
    +'<div class="actions"><button class="icon-btn" data-undo="'+it.id+'">رجّعها</button></div></div>'
  ).join("");
  document.querySelectorAll("[data-out]").forEach(b=>b.addEventListener("click",()=>{
    const it=DB.items.find(i=>i.id===b.dataset.out);if(it)markRemoved(it);
  }));
  document.querySelectorAll("[data-undo]").forEach(b=>b.addEventListener("click",()=>{
    const it=DB.items.find(i=>i.id===b.dataset.undo);
    if(it){it.removedAt=null;save();render();toast("رجعت للقائمة");}
  }));
  document.querySelectorAll("[data-edit]").forEach(b=>b.addEventListener("click",()=>openItemForm(null,b.dataset.edit)));
  document.querySelectorAll("[data-del]").forEach(b=>b.addEventListener("click",()=>{
    const it=DB.items.find(i=>i.id===b.dataset.del);
    if(it&&confirm("تمسح «"+it.name+"» نهائي؟")){
      DB.items=DB.items.filter(i=>i.id!==it.id);save();render();toast("اتمسح");
    }
  }));
}

/* ---------- نموذج الصنف ---------- */
let formBarcode="",editingId=null,qty=1,formStatus="expiry",lookupSeq=0;
function setQty(v){qty=Math.max(1,Math.min(9999,v));$("#qtyVal").textContent=qty;}
function setStatus(st){
  formStatus=STATUS_LABELS[st]?st:"expiry";
  document.querySelectorAll(".status-btn").forEach(b=>
    b.classList.toggle("active",b.dataset.status===formStatus));
}
/* الباركود يجيب اسم المنتج من قواعد بيانات مجانية (عائلة Open Food Facts) */
const SEED_PRODUCTS={
  "3017620422003":"نوتيلا Ferrero",
  "5449000000996":"كوكاكولا 330 ml",
  "6223000350065":"لبن جهينة كامل الدسم 1 لتر",
  "6223000350027":"جهينة خالي الدسم 1.5 لتر",
  "6221007032700":"سيريلاك Nestlé",
  "6281007032261":"حليب مراعي كامل الدسم 1 لتر"
};
/* قاعدة باركود محلية كبيرة (products.json: منتجات مصر والدول العربية من Open Food Facts)
   بتتحمّل بعد فتح الشاشة الأولى وبتتخزن في الكاش للشغل من غير نت */
let LOCAL_PRODUCTS=null,localProductsPromise=null;
function loadLocalProducts(){
  if(LOCAL_PRODUCTS)return Promise.resolve(LOCAL_PRODUCTS);
  if(!localProductsPromise){
    localProductsPromise=fetch("products.json")
      .then(r=>r.ok?r.json():{})
      .then(d=>{LOCAL_PRODUCTS=(d&&typeof d==="object")?d:{};return LOCAL_PRODUCTS;})
      .catch(()=>{LOCAL_PRODUCTS={};return LOCAL_PRODUCTS;});
  }
  return localProductsPromise;
}
if("requestIdleCallback" in window)requestIdleCallback(()=>loadLocalProducts(),{timeout:4000});
else setTimeout(loadLocalProducts,1500);
function barcodeVariants(code){
  const out=[code];
  if(/^0\d{12}$/.test(code))out.push(code.slice(1));      /* EAN-13 بصفر -> UPC-A */
  if(/^\d{12}$/.test(code))out.push("0"+code);            /* UPC-A -> EAN-13 */
  return out;
}
function nameFromProduct(prod){
  if(!prod)return "";
  let name=((prod.product_name_ar||"").trim()||(prod.product_name||"").trim()
    ||(prod.generic_name_ar||"").trim()||(prod.generic_name||"").trim());
  const brand=prod.brands?String(prod.brands).split(",")[0].trim():"";
  if(!name&&brand)name=brand;
  if(name&&brand&&brand.length<=25&&!/[\u0600-\u06FF]/.test(name)&&!name.toLowerCase().includes(brand.toLowerCase()))name=name+" "+brand;
  const qty=(prod.quantity||"").trim();
  if(name&&qty&&!name.includes(qty))name=name+" "+qty;
  return name.trim();
}
async function fetchProductName(host,code){
  const ctrl=new AbortController();
  const timer=setTimeout(()=>ctrl.abort(),6000);
  try{
    const res=await fetch("https://"+host+"/api/v2/product/"+encodeURIComponent(code)
      +".json?fields=product_name,product_name_ar,generic_name,generic_name_ar,brands,quantity",
      {signal:ctrl.signal});
    if(!res.ok)return "";
    const data=await res.json();
    return nameFromProduct(data&&data.product);
  }finally{clearTimeout(timer);}
}
function normalizeBarcode(code){
  return String(code||"").replace(/[٠-٩]/g,c=>"٠١٢٣٤٥٦٧٨٩".indexOf(c)).replace(/\D/g,"");
}
function setLookupMsg(text,kind){
  const msg=$("#lookupMsg");
  msg.textContent=text||"";
  msg.className="lookup-msg"+(kind?" "+kind:"");
}
/* الاسم اتلاقى: يظهر كبير في خانته، والعسكري يتنقل لوحده لخانة تاريخ اليوم */
function applyFoundName(barcode,name){
  const input=$("#itemName");
  input.value=name;
  input.classList.add("found");input.classList.remove("unknown");
  DB.products[barcode]=name;saveLocalOnly();
  setLookupMsg("اسم الصنف جه لوحده من الباركود ✓ اكتب التاريخ بس واحفظ.","ok");
  setTimeout(()=>{const d=$("#expDay");d.focus();d.scrollIntoView({block:"center",behavior:"smooth"});},80);
}
function applyUnknownName(){
  const input=$("#itemName");
  input.classList.add("unknown");input.classList.remove("found");
  setLookupMsg("المنتج ده مش معروف، اكتب اسمه مرة واحدة وهيتحفظ.","warn");
  setTimeout(()=>input.focus(),80);
}
async function lookupProductName(barcode){
  const seq=++lookupSeq;
  if(!barcode||!/^\d{8,14}$/.test(barcode))return;
  if(DB.products[barcode]){applyFoundName(barcode,DB.products[barcode]);return;}
  const seed=barcodeVariants(barcode).map(c=>SEED_PRODUCTS[c]).find(Boolean);
  if(seed){applyFoundName(barcode,seed);return;}
  /* القاعدة المحلية الكبيرة قبل أي بحث على النت — كله لوحده من غير أي زرار */
  setLookupMsg("بدور على اسم المنتج…","");
  const local=await loadLocalProducts();
  if(seq!==lookupSeq)return;
  const localName=barcodeVariants(barcode).map(c=>local[c]).find(Boolean);
  if(localName){applyFoundName(barcode,localName);return;}
  if(!navigator.onLine){applyUnknownName();return;}
  const hosts=["world.openfoodfacts.org","world.openbeautyfacts.org","world.openproductsfacts.org"];
  for(const host of hosts){
    for(const code of barcodeVariants(barcode)){
      if(seq!==lookupSeq)return;
      let name="";
      try{name=await fetchProductName(host,code);}catch(e){name="";}
      if(seq!==lookupSeq)return;
      if(name){applyFoundName(barcode,name);return;}
    }
  }
  if(seq===lookupSeq)applyUnknownName();
}
/* خانات التاريخ اليدوي: يوم / شهر / سنة */
function fillDateBoxes(iso){
  const p=String(iso||"").split("-");
  $("#expDay").value=p.length===3?String(Number(p[2])):"";
  $("#expMonth").value=p.length===3?String(Number(p[1])):"";
  $("#expYear").value=p.length===3?p[0]:"";
}
function readDateBoxes(){
  const d=$("#expDay").value.trim(),m=$("#expMonth").value.trim(),y=$("#expYear").value.trim();
  if(!d&&!m&&!y)return {iso:""};
  const day=Number(d),month=Number(m),year=Number(y);
  const nowY=new Date().getFullYear();
  if(!d||!m||!y||!(day>=1&&day<=31)||!(month>=1&&month<=12)||!(year>=nowY-2&&year<=nowY+15))
    return {error:"التاريخ غلط، راجع اليوم والشهر والسنة."};
  const dt=new Date(year,month-1,day);
  if(dt.getFullYear()!==year||dt.getMonth()!==month-1||dt.getDate()!==day)
    return {error:"التاريخ ده مش موجود، راجع اليوم والشهر."};
  return {iso:year+"-"+String(month).padStart(2,"0")+"-"+String(day).padStart(2,"0")};
}
function openItemForm(barcode,editId){
  editingId=editId||null;
  const it=editId?DB.items.find(i=>i.id===editId):null;
  formBarcode=it?(it.barcode||""):(barcode||"");
  $("#itemTitle").textContent=it?"تعديل صنف":"صنف جديد";
  $("#itemBarcode").textContent=formBarcode||"من غير باركود";
  $("#itemName").value=it?it.name:((formBarcode&&DB.products[formBarcode])||"");
  $("#itemNote").value=it?(it.note||""):"";
  fillDateBoxes(it?(it.expiry||""):"");
  setStatus(it?it.status:"expiry");
  setQty(it?Number(it.qty)||1:1);
  $("#itemError").textContent="";
  $("#itemName").classList.remove("found","unknown");
  setLookupMsg("","");
  $("#saveNextBtn").hidden=!!it;
  $("#itemOverlay").hidden=false;
  if(!it&&formBarcode){
    /* بمجرد المسح/الكتابة: البحث والاسم والتوجيه للتاريخ كله لوحده */
    lookupProductName(formBarcode);
  }else if(it){
    setTimeout(()=>$("#expDay").focus(),80);
  }else{
    setTimeout(()=>$("#itemName").focus(),80);
  }
}
function closeItemForm(){$("#itemOverlay").hidden=true;lookupSeq++;}
function saveItem(next){
  const name=$("#itemName").value.trim();
  const dateRead=readDateBoxes();
  if(dateRead.error){$("#itemError").textContent=dateRead.error;return false;}
  const expiry=dateRead.iso;
  const note=$("#itemNote").value.trim();
  if(!name){$("#itemError").textContent="اكتب اسم الصنف.";return false;}
  if(!expiry&&formStatus!=="problem"){$("#itemError").textContent="اكتب تاريخ الانتهاء: اليوم والشهر والسنة.";return false;}
  if(formBarcode)DB.products[formBarcode]=name;
  if(editingId){
    const it=DB.items.find(i=>i.id===editingId);
    if(it){it.name=name;it.expiry=expiry;it.qty=qty;it.status=formStatus;it.note=note;}
  }else{
    DB.items.push({id:uid(),barcode:formBarcode,name:name,expiry:expiry,qty:qty,
      status:formStatus,note:note,removedAt:null,createdAt:new Date().toISOString()});
  }
  save();render();closeItemForm();
  toast("اتحفظ ✓ "+name);
  if(next&&!editingId)startScan();
  return true;
}
function setupItemForm(){
  $("#qtyPlus").addEventListener("click",()=>setQty(qty+1));
  $("#qtyMinus").addEventListener("click",()=>setQty(qty-1));
  document.querySelectorAll(".status-btn").forEach(b=>
    b.addEventListener("click",()=>setStatus(b.dataset.status)));
  document.querySelectorAll(".chip[data-days]").forEach(c=>c.addEventListener("click",()=>{
    fillDateBoxes(addDaysStr(Number(c.dataset.days)));
  }));
  $("#saveBtn").addEventListener("click",()=>saveItem(false));
  $("#saveNextBtn").addEventListener("click",()=>saveItem(true));
  $("#itemCancel").addEventListener("click",closeItemForm);
  const dateBoxes=[["#expDay",2,"#expMonth"],["#expMonth",2,"#expYear"],["#expYear",4,null]];
  dateBoxes.forEach(([sel,max,next])=>{
    $(sel).addEventListener("input",()=>{
      const el=$(sel);
      el.value=el.value.replace(/[٠-٩]/g,c=>"٠١٢٣٤٥٦٧٨٩".indexOf(c)).replace(/\D/g,"").slice(0,max);
      if(next&&el.value.length>=max)$(next).focus();
    });
  });
  let manualTimer=null;
  function closeManual(){clearTimeout(manualTimer);$("#manualOverlay").hidden=true;}
  function submitManual(code){
    code=normalizeBarcode(code);
    if(code.length<8||code.length>14)return;
    closeManual();
    openItemForm(code);
  }
  $("#manualBtn").addEventListener("click",()=>{
    const input=$("#manualBarcode");
    input.value="";$("#manualMsg").textContent="";
    $("#manualOverlay").hidden=false;
    setTimeout(()=>input.focus(),80);
  });
  $("#manualCancel").addEventListener("click",closeManual);
  $("#manualBarcode").addEventListener("input",()=>{
    const input=$("#manualBarcode");
    input.value=normalizeBarcode(input.value).slice(0,14);
    const code=input.value;
    clearTimeout(manualTimer);
    $("#manualMsg").textContent=code.length>=8?"":"اكتب أرقام الباركود كاملة…";
    /* 13 أو 14 رقم = اكتمل، يشتغل فورًا. 8 أو 12 رقم يستنى لحظة صغيرة لو لسه بيكتب */
    if(code.length>=13)submitManual(code);
    else if(code.length===8||code.length===12)manualTimer=setTimeout(()=>submitManual(code),900);
  });
  $("#manualBarcode").addEventListener("keydown",(e)=>{
    if(e.key==="Enter")submitManual($("#manualBarcode").value);
  });
  $("#searchInput").addEventListener("input",render);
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
  openItemForm(normalizeBarcode(code));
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

/* ---------- التحديث الإجباري: نسخة جديدة = تحديث وإعادة تحميل مرة واحدة لوحده ---------- */
function setupAutoUpdate(){
  if(!("serviceWorker" in navigator))return;
  let reloading=false;
  navigator.serviceWorker.addEventListener("controllerchange",()=>{
    if(reloading)return;
    /* أول تثبيت خالص ما يعيدش التحميل، التحديث بس */
    try{
      if(sessionStorage.getItem("barcodeApp.swSeen")==="1"){
        reloading=true;
        toast("وصل تحديث جديد، بيحدّث البرنامج…");
        setTimeout(()=>location.reload(),600);
      }else sessionStorage.setItem("barcodeApp.swSeen","1");
    }catch(e){reloading=true;location.reload();}
  });
  window.addEventListener("load",async()=>{
    try{
      const reg=await navigator.serviceWorker.register("sw.js",{updateViaCache:"none"});
      reg.update().catch(()=>{});
      document.addEventListener("visibilitychange",()=>{
        if(document.visibilityState==="visible")reg.update().catch(()=>{});
      });
      setInterval(()=>reg.update().catch(()=>{}),15*60*1000);
    }catch(e){}
  });
}

/* ---------- البداية ---------- */
document.addEventListener("DOMContentLoaded",()=>{
  setupAuth();setupItemForm();setupScan();setupInstall();setupAutoUpdate();
  if(session&&session.refresh_token)enterApp();
  else showAuthScreen();
});
