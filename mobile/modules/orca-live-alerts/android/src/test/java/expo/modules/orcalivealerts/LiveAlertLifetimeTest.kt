package expo.modules.orcalivealerts

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveAlertLifetimeTest {
  @Test
  fun `an ongoing card expires far sooner than a final one`() {
    assertEquals(LiveAlertLifetime.ONGOING_STALE_MS, LiveAlertLifetime.timeoutFor(isOngoing = true))
    assertEquals(LiveAlertLifetime.FINAL_TIMEOUT_MS, LiveAlertLifetime.timeoutFor(isOngoing = false))
    // About 40 missed 3 s ticks: long enough that a healthy session never expires.
    assertTrue(LiveAlertLifetime.ONGOING_STALE_MS >= 40 * 3_000L)
    assertTrue(LiveAlertLifetime.ONGOING_STALE_MS < LiveAlertLifetime.FINAL_TIMEOUT_MS)
  }

  @Test
  fun `a destroyed service cancels only a session that never finished`() {
    assertTrue(LiveAlertLifetime.cancelsOnDestroy(foreground = true, finished = false))
    assertFalse(LiveAlertLifetime.cancelsOnDestroy(foreground = true, finished = true))
    // Never foreground: there is no service-owned card to cancel.
    assertFalse(LiveAlertLifetime.cancelsOnDestroy(foreground = false, finished = false))
  }

  @Test
  fun `the start sweep cancels a stale ongoing card and leaves a final one`() {
    assertTrue(LiveAlertLifetime.sweepsOnStartup(owned = false, notificationOngoing = true))
    // A final card owns its own timeout.
    assertFalse(LiveAlertLifetime.sweepsOnStartup(owned = false, notificationOngoing = false))
    // A running session, or one restored by JS, keeps its card.
    assertFalse(LiveAlertLifetime.sweepsOnStartup(owned = true, notificationOngoing = true))
  }
}
