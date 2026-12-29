package expo.modules.orcamobilewebshell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HuaweiWebView92Test {
  @Test
  fun oldPageScriptsStayClosedWithoutTheExactEngineAndBundledAssets() {
    fun select(major: Int?, provider: String? = "com.huawei.webview", api: Int = 29, pack: Boolean = true) =
      mobileWebShellPageScriptFence(major, api, { provider }, { pack })

    val refused = MobileWebShellNetworkFence.UNAVAILABLE
    assertEquals(MobileWebShellNetworkFence.HUAWEI_92_PAGE_SCRIPT, select(92))
    assertEquals(refused, select(92, provider = "com.android.webview"))
    assertEquals(refused, select(92, provider = null))
    assertEquals(refused, select(92, api = 25))
    assertEquals(refused, select(92, pack = false))
    for (major in listOf(null, 91, 93, 98)) assertEquals(refused, select(major))
    assertEquals(MobileWebShellNetworkFence.PAGE_SCRIPT, select(99, provider = null, pack = false))
  }

  @Test
  fun pageCannotRunBeforeTheNetworkBlockerEvenIfPolyfillsFailToParse() {
    val html = """<!doctype html><!-- header --><script src="/page.js"></script>""".toByteArray()
    val guarded = withMobileWebShellNetworkApiBlockerScript(html, huawei92 = true).toString(Charsets.UTF_8)
    val original = withMobileWebShellNetworkApiBlockerScript(html).toString(Charsets.UTF_8)
    val first = """<!doctype html><script src="/orca-network-api-blocker.js"></script>"""
    assertTrue(guarded.startsWith(first + """<script src="/orca-huawei-92-polyfills.js"></script><!-- header -->"""))
    assertTrue(original.startsWith(first + "<!-- header -->"))
    assertFalse(original.contains("orca-huawei-92-polyfills.js"))
  }
}
