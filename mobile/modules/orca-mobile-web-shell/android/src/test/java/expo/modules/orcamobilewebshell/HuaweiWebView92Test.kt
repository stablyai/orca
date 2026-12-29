package expo.modules.orcamobilewebshell

import org.junit.Assert.assertEquals
import org.junit.Test

class HuaweiWebView92Test {
  @Test
  fun onlyVerifiedHuaweiEnginesCanRunOlderPageScriptsAndStaleDesktopsMustUpdate() {
    fun select(major: Int?, provider: String? = "com.huawei.webview", api: Int = 29, page: Int = 10) =
      mobileWebShellPageScriptFence(major, api, page) { provider }

    val refused = MobileWebShellNetworkFence.UNAVAILABLE
    val stale = MobileWebShellNetworkFence.PAGE_TOO_OLD
    val guarded = MobileWebShellNetworkFence.PAGE_SCRIPT
    assertEquals(guarded, select(92))
    assertEquals(guarded, select(92, page = 11))
    assertEquals(stale, select(92, page = 9))
    assertEquals(stale, select(92, page = 0))
    assertEquals(refused, select(92, provider = "com.android.webview"))
    assertEquals(refused, select(92, provider = null))
    assertEquals(refused, select(92, api = 25))
    for (major in listOf(null, 70, 91, 93, 98)) assertEquals(refused, select(major))
    assertEquals(guarded, select(99, provider = null, page = 1))
  }
}
