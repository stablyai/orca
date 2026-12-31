/* oxlint-disable no-unused-vars -- throwaway measuring code, kept equal to the locally checked version */
const noop=()=>{};
const el=()=>new Proxy(function(){},{get:(t,p)=>p===Symbol.toPrimitive?()=>'':p==='style'?{}:el(),apply:()=>null,set:()=>true});
globalThis.window=globalThis;globalThis.addEventListener??=noop;globalThis.removeEventListener??=noop;
globalThis.localStorage??={getItem:()=>null,setItem:noop,removeItem:noop};
globalThis.requestAnimationFrame=(f)=>setTimeout(f,16);globalThis.cancelAnimationFrame=clearTimeout;
globalThis.matchMedia=()=>({matches:false,addEventListener:noop,removeEventListener:noop});
