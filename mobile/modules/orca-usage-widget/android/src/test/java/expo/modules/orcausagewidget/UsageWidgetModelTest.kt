package expo.modules.orcausagewidget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class UsageWidgetModelTest {
  private val now = 1_800_000_000_000L
  private val hour = 60 * 60_000L

  private fun payload(display: String, windows: String, updatedAt: Long = now) =
    parseUsagePayload(
      """{"version":1,"display":"$display","hosts":[{"id":"studio","name":"Studio","online":true,"snapshotAt":$updatedAt,
        "providers":[{"id":"claude","title":"Claude","updatedAt":$updatedAt,"windows":[$windows]}]}],"labels":{}}"""
    )!!

  private fun window(kind: String, used: Double, resetsAt: Long? = null) = UsageWindow(kind, kind, used, resetsAt)

  @Test
  fun `skips malformed entries instead of dropping the widget, and rejects what it cannot read`() {
    assertNull(parseUsagePayload("{not json"))
    assertNull(parseUsagePayload("""{"version":2,"hosts":[]}"""))
    val parsed =
      parseUsagePayload(
        """{"version":1,"hosts":[
          {"name":"no id","providers":[]},
          {"id":"empty","providers":[{"id":"codex","windows":[{"kind":"session"}]}]},
          {"id":"studio","online":true,"providers":[{"id":"claude","updatedAt":5,
            "windows":[{"kind":"session","label":"5h","usedPercent":"oops"},{"kind":"weekly","label":"7d","usedPercent":12.5,"resetsAt":null}]}]}
        ]}"""
      )!!
    assertEquals(
      listOf(UsageHost("studio", "studio", true, 0, listOf(UsageProvider("claude", "claude", 5, listOf(UsageWindow("weekly", "7d", 12.5, null)))))),
      parsed.hosts
    )
  }

  @Test
  fun `a model or pool limit closer to running out takes the weekly slot`() {
    val session = window("session", 42.0)
    val weekly = window("weekly", 68.0)
    assertEquals(listOf(session, weekly), orderWindows(listOf(session, weekly, window("fableWeekly", 20.0)), WindowChoice.AUTOMATIC, now).take(2))
    val fable = window("fableWeekly", 89.0)
    assertEquals(listOf(session, fable), orderWindows(listOf(session, weekly, fable), WindowChoice.AUTOMATIC, now).take(2))
    val nearCap = window("monthly", 61.0)
    assertEquals(listOf(session, nearCap), orderWindows(listOf(session, window("weekly", 70.0), nearCap), WindowChoice.AUTOMATIC, now).take(2))
    // A reset window is not close to anything, and pinning 7d leads with it.
    val reset = window("fableWeekly", 95.0, resetsAt = now)
    assertEquals(listOf(session, weekly), orderWindows(listOf(session, weekly, reset), WindowChoice.AUTOMATIC, now).take(2))
    assertEquals(weekly, orderWindows(listOf(session, weekly, fable), WindowChoice.WEEKLY, now).first())
    // Pool-only agents: pinning 5h leads with the 5-hour pool even when a weekly pool is more used.
    val fiveHourPool = UsageWindow("bucket", "Flash · 5h", 8.0, null, windowMinutes = 300)
    val weeklyPool = UsageWindow("bucket", "Pro · 7d", 45.0, null, windowMinutes = 10_080)
    assertEquals(listOf(fiveHourPool), pickWindows(listOf(weeklyPool, fiveHourPool), WindowChoice.SESSION, 1, now))
    assertEquals(listOf(fable), pickWindows(listOf(session, weekly, fable), WindowChoice.AUTOMATIC, 1, now))
    // With two slots the one closest to running out leads, since only the first gets the bar.
    assertEquals(listOf(fable, session), pickWindows(listOf(session, weekly, fable), WindowChoice.AUTOMATIC, 2, now))
  }

  @Test
  fun `colors follow consumption at the Usage tab's bands, also when showing what is left`() {
    assertEquals(
      listOf(UsageTone.GREEN, UsageTone.AMBER, UsageTone.AMBER, UsageTone.RED),
      listOf(59, 60, 79, 80).map(::usageTone)
    )
    val left = buildWidgetModel(payload("remaining", """{"kind":"session","label":"5h","usedPercent":82.4,"resetsAt":${now + 3 * hour + 51 * 60_000 + 30_000}}"""), null, WindowChoice.AUTOMATIC, WidgetSize(stacked = false, maxProviders = 3), now)!!
    assertEquals(MeterModel("5h", "18% left", 1800, UsageTone.RED, "Resets in 3h 51m"), left.providers.single().meters.single())
  }

  @Test
  fun `a window past its reset drops its old number`() {
    val model = buildWidgetModel(payload("used", """{"kind":"weekly","label":"7d","usedPercent":97,"resetsAt":$now}"""), null, WindowChoice.AUTOMATIC, WidgetSize(stacked = true, maxProviders = 2), now)!!
    assertEquals(MeterModel("7d", "—", 0, UsageTone.MUTED, null), model.providers.single().meters.single())
  }

  @Test
  fun `numbers go stale just past an hour, and the next refresh lands on that edge`() {
    val windows = """{"kind":"session","label":"5h","usedPercent":10,"resetsAt":${now + 5 * hour}}"""
    val atHour = payload("used", windows, updatedAt = now - hour)
    assertEquals(false, buildWidgetModel(atHour, null, WindowChoice.AUTOMATIC, WidgetSize(stacked = true, maxProviders = 2), now)!!.stale)
    assertEquals("Updated 1h ago", buildWidgetModel(atHour, null, WindowChoice.AUTOMATIC, WidgetSize(stacked = true, maxProviders = 2), now)!!.updated)
    assertEquals(true, buildWidgetModel(atHour, null, WindowChoice.AUTOMATIC, WidgetSize(stacked = true, maxProviders = 2), now + 1)!!.stale)
    assertEquals(now + 1, nextRefreshAt(atHour, now))
    assertEquals(now + 10 * 60_000, nextRefreshAt(payload("used", windows), now))
  }
}
