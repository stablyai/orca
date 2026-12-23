package expo.modules.orcalivealerts

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveAlertContrastTest {
  @Test
  fun `the shade backgrounds are the ones the guard measures against`() {
    assertEquals(0xFFF2F2F7.toInt(), LiveAlertContrast.shadeBackground(darkMode = false))
    assertEquals(0xFF1C1C1E.toInt(), LiveAlertContrast.shadeBackground(darkMode = true))
  }

  @Test
  fun `contrast follows the WCAG ratio bounds`() {
    val black = 0xFF000000.toInt()
    val white = 0xFFFFFFFF.toInt()
    assertEquals(21.0, LiveAlertContrast.contrastRatio(black, white), 0.01)
    assertEquals(1.0, LiveAlertContrast.contrastRatio(white, white), 0.001)
    // Symmetric: the order of the two colours never changes the ratio.
    assertEquals(
      LiveAlertContrast.contrastRatio(black, white),
      LiveAlertContrast.contrastRatio(white, black),
      0.001
    )
  }

  @Test
  fun `every segment colour clears the 3 to 1 guard on its own shade`() {
    for (darkMode in listOf(false, true)) {
      val ratio =
        LiveAlertContrast.contrastRatio(
          LiveAlertContrast.segmentColor(darkMode),
          LiveAlertContrast.shadeBackground(darkMode)
        )
      assertTrue("darkMode=$darkMode ratio=$ratio", ratio >= LiveAlertContrast.MIN_SEGMENT_CONTRAST)
    }
  }

  @Test
  fun `a colour that fails the guard is replaced by the high contrast variant`() {
    // The plain accent is chosen only where it already clears the guard; otherwise the fallback is.
    for (darkMode in listOf(false, true)) {
      val chosen = LiveAlertContrast.segmentColor(darkMode)
      val background = LiveAlertContrast.shadeBackground(darkMode)
      val accent = 0xFF6366F1.toInt()
      if (LiveAlertContrast.contrastRatio(accent, background) >= LiveAlertContrast.MIN_SEGMENT_CONTRAST) {
        assertEquals(accent, chosen)
      } else {
        assertFalse(chosen == accent)
      }
    }
  }
}
