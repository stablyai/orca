package expo.modules.orcamobilewebshell

import android.content.Context
import android.os.Build
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

/** CSP fences fetch/XHR; document-start script blocks unobservable WebSocket, WebRTC and
 * service workers whose native switch is process-global. Keep iOS in sync; both non-configurable
 * and non-writable are needed to prevent page replacement. */
internal val MOBILE_WEB_SHELL_NETWORK_API_BLOCKER = """
  (function(){
  var deny=function(){throw new TypeError('Network access is disabled')};
  try{Object.defineProperty(globalThis,'WebSocket',{value:deny,configurable:false,writable:false})}catch(_){}
  try{Object.defineProperty(globalThis,'RTCPeerConnection',{value:deny,configurable:false,writable:false})}catch(_){}
  try{Object.defineProperty(globalThis,'webkitRTCPeerConnection',{value:deny,configurable:false,writable:false})}catch(_){}
  try{Object.defineProperty(globalThis,'mozRTCPeerConnection',{value:deny,configurable:false,writable:false})}catch(_){}
  try{Object.defineProperty(Navigator.prototype,'serviceWorker',{get:function(){return undefined},configurable:false})}catch(_){}
  try{Object.defineProperty(navigator,'serviceWorker',{value:undefined,configurable:false,writable:false})}catch(_){}
  })();
""".trimIndent()

/** Where the page-script fallback serves the blocker. Reserved ahead of generation assets, like the chat visual frame. */
internal const val MOBILE_WEB_SHELL_NETWORK_API_BLOCKER_PATH = "/orca-network-api-blocker.js"

/** Oldest Chromium the page was run on (Huawei/Honor WebView 14 is 99); es2022 syntax needs 94. */
private const val MOBILE_WEB_SHELL_MIN_PAGE_SCRIPT_CHROMIUM = 99

internal enum class MobileWebShellNetworkFence {
  /** addDocumentStartJavaScript: every same-origin frame, before any of its scripts. */
  DOCUMENT_START_SCRIPT,

  /** The document's first script. Covers the main frame only; the CSP still fences every frame. */
  PAGE_SCRIPT,
  UNAVAILABLE
}

/** Query capability first. Vendor WebViews number packages apart from Chromium, so the fallback reads the UA's Chrome/ token. */
internal fun mobileWebShellNetworkFence(context: Context): MobileWebShellNetworkFence {
  if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
    return MobileWebShellNetworkFence.UNAVAILABLE
  }
  if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
    return MobileWebShellNetworkFence.DOCUMENT_START_SCRIPT
  }
  val userAgent = runCatching { WebSettings.getDefaultUserAgent(context) }.getOrNull()
  val major = userAgent?.let { CHROME_MAJOR.find(it)?.groupValues?.get(1)?.toIntOrNull() }
  return if (major != null && major >= MOBILE_WEB_SHELL_MIN_PAGE_SCRIPT_CHROMIUM) {
    MobileWebShellNetworkFence.PAGE_SCRIPT
  } else {
    MobileWebShellNetworkFence.UNAVAILABLE
  }
}

private val CHROME_MAJOR = Regex("""Chrome/(\d+)\.""")

internal val MOBILE_WEB_SHELL_NETWORK_API_BLOCKER_BYTES =
  MOBILE_WEB_SHELL_NETWORK_API_BLOCKER.toByteArray(Charsets.UTF_8)

private val LEADING_DOCTYPE = Regex("^\uFEFF?\\s*<!doctype[^>]*>", RegexOption.IGNORE_CASE)

/** Make the fallback blocker the document's first token after the doctype, so no earlier script can precede it.
 * The parser opens html and head around it; the document's own <html> attributes still apply. */
internal fun withMobileWebShellDocumentPrelude(document: ByteArray, blockerInDocument: Boolean): ByteArray {
  val prelude = buildString {
    if (blockerInDocument) append("<script src=\"$MOBILE_WEB_SHELL_NETWORK_API_BLOCKER_PATH\"></script>")
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      append("<meta name=\"orca-live-input-ime-learning\" content=\"1\">")
    }
  }
  if (prelude.isEmpty()) return document
  val html = document.toString(Charsets.UTF_8)
  val insertAt = LEADING_DOCTYPE.find(html)?.range?.last?.plus(1) ?: 0
  return (html.substring(0, insertAt) + prelude + html.substring(insertAt)).toByteArray(Charsets.UTF_8)
}

/** Requires DOCUMENT_START_SCRIPT; stable WebView has it from Chromium 101.
 * Use "*" so opaque-origin sandboxed visual iframes and nested srcdoc/javascript: frames also get the blocker;
 * this script only removes network APIs and exposes no bridge. */
internal fun installMobileWebShellNetworkApiBlocker(webView: WebView): ScriptHandler? {
  if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return null
  return runCatching {
    WebViewCompat.addDocumentStartJavaScript(
      webView,
      MOBILE_WEB_SHELL_NETWORK_API_BLOCKER,
      setOf("*")
    )
  }.getOrNull()
}
