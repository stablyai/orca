package expo.modules.orcamobilewebshell

import android.webkit.WebView
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat

// Match the iOS document-start script; events from this document cannot operate shell chrome.
private val DOC_PREVIEW_SCRIPT = """
  if (location.protocol === 'https:' && /^[0-9a-f]{32}\.orca-mobile-preview\.invalid$/.test(location.hostname)) {
  (function(){
    if (document.contentType === 'text/html') parent.postMessage('orca-doc-preview-ready', '*');
    let distance=0;
    const send=(phase,touches,factor)=>{
      parent.postMessage({
        type:'orca-doc-preview-pinch',phase,factor,
        x:(touches[0].screenX+touches[1].screenX)/2
      },'*');
    };
    const span=(touches)=>Math.hypot(touches[0].screenX-touches[1].screenX,touches[0].screenY-touches[1].screenY);
    addEventListener('touchstart',(e)=>{
      if(!e.isTrusted||e.touches.length!==2)return;
      distance=span(e.touches);
      if(distance>0){e.preventDefault();send('start',e.touches,1)}
    },{capture:true,passive:false});
    addEventListener('touchmove',(e)=>{
      if(!e.isTrusted||e.touches.length!==2||!distance)return;
      e.preventDefault();
      send('move',e.touches,span(e.touches)/distance);
    },{capture:true,passive:false});
    for(const event of ['touchend','touchcancel']){
      addEventListener(event,(e)=>{if(e.isTrusted&&e.touches.length<2)distance=0},true);
    }
    addEventListener('click',(e)=>{
      if(!e.isTrusted||e.defaultPrevented)return;
      const anchor=e.composedPath().find((item)=>item instanceof Element&&item.matches('a[href],area[href]'));
      if(!anchor||anchor.hasAttribute('download'))return;
      const href=anchor.getAttribute('href');
      if(href===null)return;
      let url;
      try{url=new URL(href,document.baseURI)}catch{return;}
      if(url.protocol===location.protocol&&url.host===location.host){
        if(url.pathname===location.pathname&&url.search===location.search&&(url.hash||href.startsWith('#')))return;
        e.preventDefault();return;
      }
      if(!['http:','https:','mailto:'].includes(url.protocol))return;
      e.preventDefault();
      parent.postMessage({type:'orca-doc-preview-link',url:url.href},'*');
    },true);
  })();
  }
""".trimIndent()

// Sandboxed documents have an opaque origin; the script checks the intercepted URL before acting.
internal fun installDocPreviewScript(view: WebView): ScriptHandler? = runCatching {
  WebViewCompat.addDocumentStartJavaScript(view, DOC_PREVIEW_SCRIPT, setOf("*"))
}.getOrNull()
