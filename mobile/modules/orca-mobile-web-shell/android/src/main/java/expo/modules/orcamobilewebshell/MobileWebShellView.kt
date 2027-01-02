package expo.modules.orcamobilewebshell

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.Configuration
import androidx.core.view.doOnPreDraw
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

/** React Native's handle on one document: it lays the WebView out and forwards what it reports. */
@SuppressLint("ViewConstructor")
internal class OrcaMobileWebShellView(
  context: Context,
  appContext: AppContext
) : ExpoView(context, appContext), MobileWebShellDocumentSink {
  private val onLoadState by EventDispatcher<Map<String, Any>>()
  private val onBridgeMessage by EventDispatcher<Map<String, Any>>()
  private val onExternalNavigation by EventDispatcher<Map<String, Any>>()

  private var generationDirectory = ""
  private var sessionId = ""
  private var bridgeEnabled = false
  private var appPage = false
  /** Taken on the first prop commit, not in init: the session id says whether a spare was booted for it. */
  private var document: MobileWebShellDocument? = null

  fun setGenerationDirectory(value: String) {
    generationDirectory = value
  }

  fun setSessionId(value: String) {
    sessionId = value
  }

  fun setBridgeEnabled(value: Boolean) {
    bridgeEnabled = value
  }

  fun setAppPage(value: Boolean) {
    appPage = value
  }

  fun propsDidUpdate() {
    val current = document ?: hostDocument().also { document = it }
    current.isAppPage = appPage
    current.apply(generationDirectory, sessionId, bridgeEnabled)
  }

  private fun hostDocument(): MobileWebShellDocument {
    val document = MobileWebShellSparePool.document(context, sessionId, this)
    addView(document.webView, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    // Why: Chromium reports an unpaused, never-attached WebView as visible, and a screen pushed under another never attaches.
    if (!isAttachedToWindow) document.pause()
    return document
  }

  // A native search screen owns Android focus until the stack exposes this WebView again.
  fun restoreSearchFocus() {
    val page = document?.webView ?: return
    page.post {
      page.doOnPreDraw {
        if (document?.webView === page && bridgeEnabled && page.isShown) {
          page.requestFocus()
          page.evaluateJavascript("window.dispatchEvent(new Event('orca-search-return'))", null)
        }
      }
      page.invalidate()
    }
  }

  fun postBridgeMessage(json: String) {
    val current = document ?: throw MobileWebShellBridgeUnavailableException()
    current.postBridgeMessage(json)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    document?.resume()
    document?.followDisplaySettings()
  }

  // Reaches only an attached view; a covered screen's catches up as it comes back.
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    document?.followDisplaySettings()
  }

  // Stay paused whenever off-window so the page reads hidden, as a buried WKWebView does on iOS.
  override fun onDetachedFromWindow() {
    document?.pause()
    super.onDetachedFromWindow()
  }

  /** Expo calls this once React Native is done with the view. */
  fun destroyWebView() {
    document?.destroyWebView()
  }

  override fun documentLoadState(payload: Map<String, Any>) = onLoadState(payload)

  override fun documentBridgeMessage(json: String) = onBridgeMessage(mapOf("json" to json))

  override fun documentExternalNavigation(url: String) = onExternalNavigation(mapOf("url" to url))
}
