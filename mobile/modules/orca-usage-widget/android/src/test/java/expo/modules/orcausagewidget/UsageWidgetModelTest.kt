package expo.modules.orcausagewidget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UsageWidgetModelTest {
  private val now = 1_800_000_000_000L
  private val minute = 60_000L
  private val hour = 60 * minute
  private val day = 24 * hour

  private fun payload(display: String, windows: String, updatedAt: Long = now) =
    parseUsagePayload(
      """{"version":1,"display":"$display","hosts":[{"id":"studio","name":"Studio","online":true,"snapshotAt":$updatedAt,
        "providers":[{"id":"claude","title":"Claude","updatedAt":$updatedAt,"windows":[$windows]}]}],"labels":{}}"""
    )!!

  private fun window(kind: String, used: Double, resetsAt: Long? = null) = UsageWindow(kind, kind, used, resetsAt)

  private fun limit(kind: String, label: String, used: Int, resetsIn: Long? = null, minutes: Int = 0) =
    """{"kind":"$kind","label":"$label","usedPercent":$used,"windowMinutes":$minutes,"resetsAt":${resetsIn?.let { now + it }}}"""

  private fun agent(id: String, vararg limits: String) =
    """{"id":"$id","title":"${id.replaceFirstChar(Char::uppercase)}","updatedAt":$now,"windows":[${limits.joinToString(",")}]}"""

  private fun desktop(vararg agents: String) =
    parseUsagePayload(
      """{"version":1,"display":"used","hosts":[{"id":"studio","name":"Studio","online":true,"snapshotAt":$now,
        "providers":[${agents.joinToString(",")}]}],"labels":{}}"""
    )!!

  // Claude's Fable limit is its most used; Grok has no 5h limit; Antigravity has only pools.
  private val fleet =
    desktop(
      agent("claude", limit("session", "5h", 63, hour + 13 * minute), limit("weekly", "7d", 33, 6 * day), limit("fableWeekly", "Fable", 89, 2 * day)),
      agent("codex", limit("session", "5h", 0, 4 * hour + 56 * minute), limit("weekly", "7d", 92, day + 8 * hour)),
      agent("grok", limit("weekly", "7d", 64, 4 * day)),
      agent("antigravity", limit("bucket", "Gemini Pro · 7d", 45, 2 * day, 10_080), limit("bucket", "Gemini Flash · 5h", 8, hour, 300))
    )

  private fun model(settings: WidgetSettings = WidgetSettings(), width: WidgetWidth = WidgetWidth.WIDE, rows: Int = 4, payload: UsagePayload = fleet) =
    buildWidgetModel(payload, settings, WidgetSize(width, rows), now)!!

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
  fun `highest usage leads with the limit closest to running out, and a pinned limit keeps its place`() {
    val session = window("session", 42.0)
    val weekly = window("weekly", 68.0)
    assertEquals(listOf(session, weekly), orderWindows(listOf(session, weekly, window("fableWeekly", 20.0)), now).take(2))
    val fable = window("fableWeekly", 89.0)
    assertEquals(listOf(session, fable), orderWindows(listOf(session, weekly, fable), now).take(2))
    val nearCap = window("monthly", 61.0)
    assertEquals(listOf(session, nearCap), orderWindows(listOf(session, window("weekly", 70.0), nearCap), now).take(2))
    // Pinning 7d leads with it.
    assertEquals(listOf(weekly), pickWindows(listOf(session, weekly, fable), WindowChoice.WEEKLY, 1, now))
    // Pool-only agents: pinning 5h leads with the 5-hour pool even when a weekly pool is more used.
    val fiveHourPool = UsageWindow("bucket", "Flash · 5h", 8.0, null, windowMinutes = 300)
    val weeklyPool = UsageWindow("bucket", "Pro · 7d", 45.0, null, windowMinutes = 10_080)
    assertEquals(listOf(fiveHourPool), pickWindows(listOf(weeklyPool, fiveHourPool), WindowChoice.SESSION, 1, now))
    assertEquals(listOf(fable), pickWindows(listOf(session, weekly, fable), WindowChoice.HIGHEST, 1, now))
    // With two slots the one closest to running out leads, since only the first gets the bar.
    assertEquals(listOf(fable, session), pickWindows(listOf(session, weekly, fable), WindowChoice.HIGHEST, 2, now))
    // Also where a model limit near its cap holds the weekly slot: 7d at 70% is still the highest.
    val highWeekly = window("weekly", 70.0)
    assertEquals(listOf(highWeekly, session), pickWindows(listOf(session, highWeekly, nearCap), WindowChoice.HIGHEST, 2, now))
  }

  @Test
  fun `5h and 7d keep their columns, and an agent missing one fills up with its most used limits`() {
    val session = window("session", 42.0)
    val weekly = window("weekly", 68.0)
    val fable = window("fableWeekly", 89.0)
    // Fable is more used than either, but 5h and 7d are what the columns promise.
    assertEquals(listOf(session, weekly), pickWindows(listOf(fable, weekly, session), WindowChoice.BOTH, 2, now))
    assertEquals(listOf(weekly, fable), pickWindows(listOf(window("monthly", 10.0), fable, weekly), WindowChoice.BOTH, 2, now))
    assertEquals(listOf(weekly), pickWindows(listOf(weekly), WindowChoice.BOTH, 2, now))
  }

  @Test
  fun `colors follow consumption at the Usage tab's bands, also when showing what is left`() {
    assertEquals(
      listOf(UsageTone.GREEN, UsageTone.AMBER, UsageTone.AMBER, UsageTone.RED),
      listOf(79, 80, 89, 90).map(::usageTone)
    )
    val left = buildWidgetModel(payload("remaining", """{"kind":"session","label":"5h","usedPercent":82.4,"resetsAt":${now + 3 * hour + 51 * minute + 30_000}}"""), WidgetSettings(), WidgetSize(WidgetWidth.WIDE, 3), now)!!
    assertEquals(MeterModel("5h", "18% left", 1800, UsageTone.AMBER, "Resets in 3h 51m", "3h 51m"), left.rows.single().meter)
  }

  @Test
  fun `a limit reads zero from its reset on, as in the app, and the next refresh lands on that moment`() {
    val reset = now + 5 * minute
    val windows = """{"kind":"weekly","label":"7d","usedPercent":97,"resetsAt":$reset}"""
    val used = payload("used", windows)
    fun drawn(payload: UsagePayload, at: Long) = buildWidgetModel(payload, WidgetSettings(), WidgetSize(WidgetWidth.WIDE, 1), at)!!
    assertEquals(MeterModel("7d", "97%", 9700, UsageTone.RED, "Resets in 1m", "1m"), drawn(used, reset - 1).rows.single().meter)
    assertEquals(reset, nextRefreshAt(used, now))
    assertEquals(MeterModel("7d", "0%", 0, UsageTone.GREEN), drawn(used, reset).rows.single().meter)
    assertEquals(MeterModel("7d", "100% left", 10_000, UsageTone.GREEN), drawn(payload("remaining", windows), reset).rows.single().meter)
    // The reading itself still ages: assumed numbers dim like any other.
    val nextDay = drawn(used, reset + day)
    assertEquals(true to "0%", nextDay.stale to nextDay.rows.single().meter.value)
  }

  @Test
  fun `a limit past its reset ranks as unused, behind a running limit nobody has used`() {
    val session = window("session", 100.0, resetsAt = now)
    val fable = window("fableWeekly", 95.0, resetsAt = now)
    val weekly = window("weekly", 0.0, resetsAt = now + day)
    val limits = listOf(session, fable, weekly)
    assertEquals(listOf(session, fable), pickWindows(limits, WindowChoice.HIGHEST, 2, now - 1))
    assertEquals(listOf(weekly, session), pickWindows(limits, WindowChoice.HIGHEST, 2, now))
    // Fable no longer takes the weekly slot, and 5h keeps its column.
    assertEquals(listOf(session, weekly, fable), orderWindows(limits, now))
    assertEquals(listOf(session, weekly), pickWindows(limits, WindowChoice.BOTH, 2, now))

    // Automatic: Claude's spent limit no longer puts it first, and it ties with Codex's 0% in the Usage tab's order.
    val agents = desktop(agent("claude", limit("weekly", "7d", 100, 0)), agent("codex", limit("weekly", "7d", 0, day)), agent("grok", limit("weekly", "7d", 20, day)))
    assertEquals(listOf("grok"), model(rows = 1, payload = agents).rows.map { it.id })
    assertEquals(listOf("claude", "grok"), model(rows = 2, payload = agents).rows.map { it.id })
  }

  @Test
  fun `numbers go stale just past an hour, and the next refresh lands on that edge`() {
    val windows = """{"kind":"session","label":"5h","usedPercent":10,"resetsAt":${now + 5 * hour}}"""
    val atHour = payload("used", windows, updatedAt = now - hour)
    val size = WidgetSize(WidgetWidth.SMALL, 2)
    assertEquals(false, buildWidgetModel(atHour, WidgetSettings(), size, now)!!.stale)
    assertEquals("Updated 1h ago", buildWidgetModel(atHour, WidgetSettings(), size, now)!!.updated)
    assertEquals(true, buildWidgetModel(atHour, WidgetSettings(), size, now + 1)!!.stale)
    assertEquals(now + 1, nextRefreshAt(atHour, now))
    assertEquals(now + 10 * minute, nextRefreshAt(payload("used", windows), now))
  }

  @Test
  fun `the standard layout puts 5h beside 7d, with reset times only where the size has room`() {
    val wide = model()
    assertEquals(RowStyle.DOUBLE_SIDE, wide.style)
    // Every agent fits, in the Usage tab's order.
    assertEquals(listOf("claude", "codex", "grok", "antigravity"), wide.rows.map { it.id })
    val claude = wide.rows[0]
    assertEquals(MeterModel("5h", "63%", 6300, UsageTone.GREEN, "Resets in 1h 13m", "1h 13m"), claude.meter)
    assertEquals(MeterModel("7d", "33%", 3300, UsageTone.GREEN, "Resets in 6d", "6d"), claude.second)
    // One limit takes the row alone; pools stand in for an agent without 5h and 7d.
    assertEquals("7d" to null, wide.rows[2].let { it.meter.label to it.second })
    assertEquals(listOf("Gemini Pro · 7d", "Gemini Flash · 5h"), wide.rows[3].let { listOf(it.meter.label, it.second?.label) })

    // Below the name column's width the name gets its own line; a small widget hides reset times unless asked.
    assertEquals(RowStyle.DOUBLE, model(width = WidgetWidth.MID).style)
    assertEquals("Resets in 1h 13m", model(width = WidgetWidth.MID).rows[0].meter.resets)
    val small = model(width = WidgetWidth.SMALL, rows = 2)
    assertEquals(RowStyle.DOUBLE, small.style)
    assertEquals(listOf(null, null), small.rows[0].let { listOf(it.meter.resets, it.second?.resets) })
    assertEquals("1h 13m", model(WidgetSettings(reset = ResetChoice.SHOW), WidgetWidth.SMALL, 2).rows[0].meter.resetsBrief)
    assertNull(model(WidgetSettings(reset = ResetChoice.HIDE)).rows[0].meter.resets)
  }

  @Test
  fun `a small widget names one shared limit in its header, and mixed limits on each row`() {
    val weekly = model(WidgetSettings(window = WindowChoice.WEEKLY), WidgetWidth.SMALL, 2)
    assertEquals(RowStyle.SINGLE, weekly.style)
    assertEquals("7d", weekly.note)
    assertEquals(listOf(RowModel("claude", "Claude", MeterModel("7d", "33%", 3300, UsageTone.GREEN)), RowModel("codex", "Codex", MeterModel("7d", "92%", 9200, UsageTone.RED))), weekly.rows)
    // Asked for, the reset time takes the line under the bar.
    assertEquals("Resets in 6d", model(WidgetSettings(window = WindowChoice.WEEKLY, reset = ResetChoice.SHOW), WidgetWidth.SMALL, 2).rows[0].caption)

    // Claude's highest is Fable, Codex's is 7d: each row names its own, beside the percent.
    val highest = model(WidgetSettings(window = WindowChoice.HIGHEST), WidgetWidth.SMALL, 2)
    assertNull(highest.note)
    assertEquals(listOf("Fable", "7d"), highest.rows.map { it.label })
    assertEquals(listOf(null, null), highest.rows.map { it.caption })
    // A pool's long name would squeeze the agent's, so it moves under the bar.
    val pools = model(WidgetSettings(window = WindowChoice.HIGHEST, chooseAgents = true, agents = listOf("antigravity", "grok")), WidgetWidth.SMALL, 2)
    assertEquals(listOf(null, "7d"), pools.rows.map { it.label })
    assertEquals(listOf("Gemini Pro · 7d", null), pools.rows.map { it.caption })
    // 5h pinned: Grok has none and shows 7d, so the header can't speak for every row.
    assertNull(model(WidgetSettings(window = WindowChoice.SESSION, chooseAgents = true, agents = listOf("claude", "grok")), WidgetWidth.SMALL, 2).note)

    // A wide widget's header holds the update time, so every row names its limit.
    val wide = model(WidgetSettings(window = WindowChoice.WEEKLY))
    assertNull(wide.note)
    assertEquals(listOf("7d", "7d", "7d", "Gemini Pro · 7d"), wide.rows.map { it.label })
    assertEquals("Resets in 6d", wide.rows[0].caption)
  }

  @Test
  fun `a small widget showing what is left keeps each limit's name beside a bare number, and says so once in the header`() {
    // 5h is past its reset and 7d unused: the widest numbers there are.
    val windows = limit("session", "5h", 97, -minute) + "," + limit("weekly", "7d", 0, day)
    val left = payload("remaining", windows)
    val small = model(width = WidgetWidth.SMALL, rows = 2, payload = left)
    assertEquals("% left", small.note)
    assertEquals(
      listOf(MeterModel("5h", "100%", 10_000, UsageTone.GREEN), MeterModel("7d", "100%", 10_000, UsageTone.GREEN)),
      small.rows.single().let { listOf(it.meter, it.second) }
    )
    // One limit for every row, and the single bar.
    val weekly = model(WidgetSettings(window = WindowChoice.WEEKLY), WidgetWidth.SMALL, 2, left)
    assertEquals("7d · % left" to "100%", weekly.note to weekly.rows.single().meter.value)
    val bar = model(WidgetSettings(layout = LayoutChoice.SINGLE_BAR), WidgetWidth.SMALL, 1, left)
    assertEquals("% left" to "100%", bar.note to bar.rows.single().meter.value)

    // A wider widget writes the phrase on each limit, unless the renderer finds it too long for its columns.
    val wide = model(payload = left)
    assertEquals(null to "100% left", wide.note to wide.rows.single().meter.value)
    val crowded = buildWidgetModel(left, WidgetSettings(), WidgetSize(WidgetWidth.WIDE, 4), now, bare = true)!!
    assertEquals("% left" to "100%", crowded.note to crowded.rows.single().meter.value)

    // Used percentages are bare already and need no word for it.
    val used = model(width = WidgetWidth.SMALL, rows = 2, payload = payload("used", windows))
    assertEquals(null to "0%", used.note to used.rows.single().meter.value)
    // Each language words it its own way, with the number first or last.
    assertEquals("Осталось %", UsageLabels(org.json.JSONObject("""{"percentLeft":"Осталось %s%"}""")).percentUnit)
  }

  @Test
  fun `single bar keeps one limit per row, its other limit as text, and drops only the reset time when hidden`() {
    val bar = WidgetSettings(layout = LayoutChoice.SINGLE_BAR, window = WindowChoice.HIGHEST)
    val wide = model(bar)
    assertEquals(RowStyle.BAR, wide.style)
    val claude = wide.rows[0]
    assertEquals("Fable" to "Fable · Resets in 2d", claude.meter.label to claude.caption)
    assertEquals("5h" to "63%", claude.second?.let { it.label to it.value })
    assertEquals("Fable", model(bar.copy(reset = ResetChoice.HIDE)).rows[0].caption)

    // 5h and 7d in that order when both are asked for.
    assertEquals(listOf("5h", "7d"), model(bar.copy(window = WindowChoice.BOTH)).rows[0].let { listOf(it.meter.label, it.second?.label) })

    val small = model(bar, WidgetWidth.SMALL, 2)
    assertEquals(RowStyle.BAR_STACKED, small.style)
    assertEquals(listOf("Fable", "7d"), small.rows.map { it.caption })
    assertNull(small.rows[0].second)
    // Room to spare: each of one agent's two limits gets a row of its own.
    val split = model(bar.copy(chooseAgents = true, agents = listOf("claude")), WidgetWidth.MID, 2)
    assertEquals(listOf("Fable · Resets in 2d", "5h · Resets in 1h 13m"), split.rows.map { it.caption })
    assertEquals(listOf("claude", "claude"), split.rows.map { it.id })
  }

  @Test
  fun `the most used agents show in the Usage tab's order, chosen ones in theirs, and choosing none leaves the widget empty`() {
    // Codex and Claude are the most used; Grok gives way first, and the two keep the tab's order.
    assertEquals(listOf("claude", "codex"), model(rows = 2).rows.map { it.id })
    assertEquals(listOf("codex"), model(rows = 1).rows.map { it.id })
    val chosen = WidgetSettings(chooseAgents = true, agents = listOf("grok", "gone", "claude", "codex"))
    assertEquals(listOf("grok", "claude", "codex"), model(chosen).rows.map { it.id })
    assertEquals(listOf("grok", "claude"), model(chosen, rows = 2).rows.map { it.id })
    // The list is kept while the most used are shown, and ignored.
    assertEquals(listOf("claude", "codex"), model(chosen.copy(chooseAgents = false), rows = 2).rows.map { it.id })
    assertEquals(emptyList<RowModel>(), model(chosen.copy(agents = emptyList())).rows)
    // Agents this desktop doesn't report give way to the most used rather than a blank widget.
    assertEquals(listOf("claude", "codex"), model(chosen.copy(agents = listOf("gone")), rows = 2).rows.map { it.id })
  }

  @Test
  fun `settings survive a round trip, and what an older build saved still reads`() {
    val settings = WidgetSettings("studio", true, listOf("grok", "claude"), WindowChoice.WEEKLY, LayoutChoice.SINGLE_BAR, ResetChoice.HIDE)
    assertEquals(settings, WidgetSettings.from(settings.stored()::get))
    assertEquals(WidgetSettings(), WidgetSettings.from(WidgetSettings().stored()::get))
    // The first Edit widget sheet saved a desktop and "auto", "session" or "weekly"; "auto" was its Highest usage.
    val legacy = mapOf("desktop" to "studio", "window" to "auto")
    assertEquals(WidgetSettings(desktop = "studio", window = WindowChoice.HIGHEST), WidgetSettings.from(legacy::get))
    assertEquals(WindowChoice.SESSION, WidgetSettings.from(mapOf("window" to "session")::get).window)
    assertEquals(WindowChoice.WEEKLY, WidgetSettings.from(mapOf("window" to "weekly")::get).window)
    // Nothing saved, or a value from a newer build: the defaults.
    assertEquals(WidgetSettings(), WidgetSettings.from { null })
    assertEquals(WidgetSettings(), WidgetSettings.from(mapOf("window" to "hourly", "layout" to "grid", "reset" to "blink", "agentMode" to "?")::get))
  }

  @Test
  fun `both picker entries draw from one model, where the size picks the layout`() {
    // The 2x2 entry adds nothing of its own, so rendering, refresh and settings can't differ.
    assertEquals(OrcaUsageWidgetProvider::class.java, OrcaUsageSmallWidgetProvider::class.java.superclass)
    assertEquals(0, OrcaUsageSmallWidgetProvider::class.java.declaredMethods.size)

    // A Pixel's 2x2 and 4x2, in dp: two agents, as on iOS, and three with their reset lines.
    val defaults = WidgetSettings()
    assertEquals(WidgetSize(WidgetWidth.SMALL, 2), widgetSizeFor(170, 222, defaults))
    assertEquals(WidgetSize(WidgetWidth.WIDE, 3), widgetSizeFor(359, 222, defaults))
    assertEquals(WidgetSize(WidgetWidth.MID, 2), widgetSizeFor(265, 222, defaults))
    for (window in WindowChoice.entries) {
      for (reset in ResetChoice.entries) {
        val settings = WidgetSettings(window = window, reset = reset)
        assertEquals("$settings", 2, widgetSizeFor(170, 222, settings).maxProviders)
        assertEquals("$settings", 4, widgetSizeFor(170, 460, settings).maxProviders)
      }
    }
    // The single bar keeps its second limit from 300dp, where the standard layout still stacks the name.
    assertEquals(WidgetWidth.WIDE, widgetSizeFor(300, 222, WidgetSettings(layout = LayoutChoice.SINGLE_BAR)).width)
    assertEquals(WidgetWidth.MID, widgetSizeFor(300, 222, defaults).width)

    // RemoteViews takes at most 16 sizes, each under its own key.
    for (layout in LayoutChoice.entries) {
      for (window in WindowChoice.entries) {
        for (reset in ResetChoice.entries) {
          val settings = WidgetSettings(layout = layout, window = window, reset = reset)
          val keys = widgetSizes().map { minWidthDp(it.width, layout) to minHeightDp(it, settings) }
          assertTrue("$settings", keys.size <= 16 && keys.distinct().size == keys.size)
        }
      }
    }
  }
}
