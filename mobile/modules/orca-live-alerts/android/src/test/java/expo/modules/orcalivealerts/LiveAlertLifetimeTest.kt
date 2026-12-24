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
  fun `the service ends a session whose controller stopped reporting`() {
    // A foreground-service notification is exempt from the platform's REASON_TIMEOUT cancellation,
    // so the service keeps its own deadline.
    val beat = 1_000_000L
    assertFalse(LiveAlertLifetime.serviceExpired(beat, beat + 3_000L))
    assertFalse(LiveAlertLifetime.serviceExpired(beat, beat + LiveAlertLifetime.SERVICE_STALE_MS - 1))
    assertTrue(LiveAlertLifetime.serviceExpired(beat, beat + LiveAlertLifetime.SERVICE_STALE_MS))
    // A later heartbeat restarts the window.
    assertFalse(LiveAlertLifetime.serviceExpired(beat + 60_000L, beat + 90_000L))
  }

  @Test
  fun `a sleeping device is not mistaken for a dead controller`() {
    // The service measures with SystemClock.uptimeMillis, which stops during deep sleep, so a
    // long sleep adds nothing to the elapsed value. Wall time would have expired the card.
    val beat = 1_000_000L
    val awakeAfterSleep = beat + 3_000L
    assertFalse(LiveAlertLifetime.serviceExpired(beat, awakeAfterSleep))
  }

  @Test
  fun `a delayed start after finish keeps the final card instead of a placeholder`() {
    // A queued ACTION_SHOW can arrive after finish(final). The start still owes startForeground,
    // but satisfying it with a placeholder and then finish(null) would delete the final card.
    val final = LiveAlertPayload.parse("""{"phase":"final","title":"Done","text":"Created it."}""")!!
    val decision = LiveAlertLifetime.startAfterFinish(final, alreadyForeground = false)
    assertEquals(LiveAlertLifetime.StartAfterFinish.Keep(final), decision)
    // Already foreground: this start owes nothing, so the card must not be touched.
    assertEquals(
      LiveAlertLifetime.StartAfterFinish.Nothing,
      LiveAlertLifetime.startAfterFinish(final, alreadyForeground = true)
    )
    // No final card kept: a placeholder satisfies the obligation and is then removed.
    assertEquals(
      LiveAlertLifetime.StartAfterFinish.Placeholder,
      LiveAlertLifetime.startAfterFinish(null, alreadyForeground = false)
    )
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
