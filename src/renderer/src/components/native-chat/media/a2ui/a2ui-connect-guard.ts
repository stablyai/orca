// The frame's destination control. The catalog's word_cloud submits each typed word to the
// `write_url` its block names — a no-CORS GET the frame's CSP (connect-src https:) would let
// reach any host the agent picked. The guard script injected into the document holds every
// fetch and XHR whose origin the host has not approved and asks over the document link; an
// approved origin passes through, an allowed one resumes, a denied one rejects. The bundle's
// own resources are links and images, never fetches, so the guard gates the surface's typed
// submissions and nothing it loads.
//
// Two transports survive the approval: a cors fetch goes out with redirect manual — a redirect
// from an approved endpoint must not carry the submission past the approved hop — and a
// no-cors submission, which fetch rejects under manual redirects, is mediated: the parent
// fetches it, cors-mode and redirect manual, because the submission never reads its response.
// The proof binds the document's pushes: a sibling frame has its own.

const APPROVED_CONNECTS = new Map<string, Set<string>>()

/** The origins a session approved; a remounted frame starts approved again. */
export function a2uiConnectApproved(sessionId: string, origin: string): boolean {
  return APPROVED_CONNECTS.get(sessionId)?.has(origin) === true
}

export function approveA2uiConnect(sessionId: string, origin: string): void {
  const approved = APPROVED_CONNECTS.get(sessionId)
  if (approved?.has(origin) === true) {
    return
  }
  const next = new Set(approved ?? [])
  next.add(origin)
  APPROVED_CONNECTS.set(sessionId, next)
}

export function releaseA2uiConnectSession(sessionId: string): void {
  APPROVED_CONNECTS.delete(sessionId)
}

/** The document's half: hold unapproved origins, resume or reject on the host's reply. */
export function connectGuardSource(proof: string): string {
  return `(function(){
var held=new Map(),approved=new Set(),next=0;
var proof=${JSON.stringify(proof)};
function originOf(url){try{return new URL(url,location.href).origin;}catch(e){return null;}}
function ask(url,allow,deny){
  var id=++next;
  held.set(id,{url:url,allow:allow,deny:deny});
  window.parent.postMessage({orcaConnect:{id:id,url:url,proof:proof}},"*");
}
// An approved endpoint may redirect a submission — typed word included — to another origin,
// so guarded requests never follow redirects: manual stops the chain at the approved hop.
function manual(init){return Object.assign({},init,{redirect:"manual"});}
function submit(url,init){
  window.parent.postMessage({orcaSubmit:{url:url,method:(init&&init.method)||"GET",body:init&&init.body,proof:proof}},"*");
}
var nativeFetch=window.fetch.bind(window);
window.fetch=function(input,init){
  var url=typeof input==="string"?input:(input&&input.url)||"";
  // no-cors fetch rejects under manual redirects, so those submissions go mediated.
  var noCors=(init&&init.mode==="no-cors");
  if(approved.has(originOf(url))){
    if(noCors){submit(url,init);return Promise.resolve({status:0});}
    return nativeFetch(input,manual(init));
  }
  return new Promise(function(resolve,reject){
    ask(url,function(){
      if(noCors){submit(url,init);resolve({status:0});}
      else{resolve(nativeFetch(input,manual(init)));}
    },reject);
  });
};
// A guarded xhr send is mediated through fetch on release: send() has no redirect control, and
// the mediated response lands on the caller's own xhr as status, body and a load event.
var nativeOpen=XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open=function(method,url){
  this.__orcaConnectMethod=method;
  this.__orcaConnectUrl=url;
  return nativeOpen.apply(this,arguments);
};
XMLHttpRequest.prototype.send=function(){
  var url=this.__orcaConnectUrl||"";
  var self=this,args=arguments;
  function mediated(){
    nativeFetch(url,{redirect:"manual",method:self.__orcaConnectMethod||"GET",body:args[0]}).then(
      function(response){
        response.text().then(function(body){
          Object.defineProperty(self,"status",{value:response.status,configurable:true});
          Object.defineProperty(self,"responseText",{value:body,configurable:true});
          if(typeof self.dispatchEvent==="function"&&typeof Event==="function"){
            self.dispatchEvent(new Event("load"));
          }
        });
      },
      function(){
        if(typeof self.dispatchEvent==="function"&&typeof Event==="function"){
          self.dispatchEvent(new Event("error"));
        }
      }
    );
  }
  if(approved.has(originOf(url)))return mediated();
  return new Promise(function(resolve,reject){
    ask(url,function(){mediated();resolve(undefined)},reject);
  });
};
window.addEventListener("message",function(event){
  var data=event.data;
  if(!data||typeof data!=="object")return;
  // The parent asks for the live model before a remount discards it: the bundle's input writes
  // land on window._A2UI_SURFACES[sid].dataModel, and a fresh document copies the create's model.
  if(data.orcaSnapshotRequest){
    var st=window._A2UI_SURFACES&&window._A2UI_SURFACES[data.orcaSnapshotRequest.surfaceId];
    var model;
    try{model=st&&st.dataModel?JSON.parse(JSON.stringify(st.dataModel)):undefined;}catch(e){model=undefined;}
    window.parent.postMessage({orcaSnapshot:{surfaceId:data.orcaSnapshotRequest.surfaceId,model:model,proof:proof}},"*");
    return;
  }
  // Only the parent answers: any window holding this frame could otherwise guess a small
  // sequential id and release a held request.
  if(data.orcaConnectReply){
    if(event.source!==window.parent)return;
    var entry=held.get(data.orcaConnectReply.id);
    if(!entry)return;
    held.delete(data.orcaConnectReply.id);
    if(data.orcaConnectReply.allow)approved.add(originOf(entry.url));
    if(data.orcaConnectReply.allow)entry.allow();else entry.deny();
  }
},true);
// Detach and navigation both fire pagehide while the window still owns the store: the parent's
// link port may already be dead by then, so the push goes over the window, not the port.
window.addEventListener("pagehide",function(){
  var out={};
  var surfaces=window._A2UI_SURFACES||{};
  for(var sid in surfaces){
    var st=surfaces[sid];
    if(st&&st.dataModel){
      try{out[sid]=JSON.parse(JSON.stringify(st.dataModel));}catch(e){}
    }
  }
  window.parent.postMessage({orcaSnapshot:{surfaces:out,proof:proof}},"*");
});
})();`
}

/** The document's half, wrapped for the head injection. */
export function connectGuardScript(proof: string): string {
  return `<script>${connectGuardSource(proof)}</script>`
}
