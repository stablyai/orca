package expo.modules.orcamobilewebshell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MobileWebShellBridgeTest {
  @Test
  fun readsOnlySelectionBoundaryControlFrames() {
    assertEquals(
      true,
      mobileWebShellSelectionBoundaryFrame(MOBILE_WEB_SHELL_SELECTION_BOUNDARY_ACTIVE_FRAME)
    )
    assertEquals(
      false,
      mobileWebShellSelectionBoundaryFrame(MOBILE_WEB_SHELL_SELECTION_BOUNDARY_INACTIVE_FRAME)
    )
    assertNull(mobileWebShellSelectionBoundaryFrame("""{"v":1,"type":"ready"}"""))
  }
}
