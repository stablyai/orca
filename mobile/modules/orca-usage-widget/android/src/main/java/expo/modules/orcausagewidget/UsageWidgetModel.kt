package expo.modules.orcausagewidget

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import kotlin.math.max
import kotlin.math.roundToInt

// The app refreshes the widget only while it is open and connected, so old numbers fade instead of passing as live.
internal const val STALE_AFTER_MS = 60 * 60_000L
private const val MINUTE_MS = 60_000L
private const val SLOT = "%s"
private const val SESSION = "session"
private const val WEEKLY = "weekly"
private const val BUCKET = "bucket"
private const val SESSION_MINUTES = 300
private const val WEEKLY_MINUTES = 10_080
// A model or pool limit at least this used takes the weekly slot even when weekly is higher.
private const val PROMOTE_PERCENT = 60.0
private const val PAYLOAD_VERSION = 1

internal enum class UsageTone { GREEN, AMBER, RED }

/** Which limits each agent shows; stored per widget. */
internal enum class WindowChoice(val stored: String, private val legacy: String? = null) {
  /** 5h beside 7d, or an agent's two most used limits when it has neither. */
  BOTH("both"),
  // "auto" is what the first Edit widget sheet saved for Highest usage.
  HIGHEST("highest", "auto"),
  SESSION("session"),
  WEEKLY("weekly");

  companion object {
    fun from(stored: String?): WindowChoice = entries.firstOrNull { it.stored == stored || (stored != null && it.legacy == stored) } ?: BOTH
  }
}

internal enum class LayoutChoice(val stored: String) {
  /** The iOS widget's shape: 5h and 7d side by side. */
  STANDARD("standard"),
  /** One limit per row on a full-width bar. */
  SINGLE_BAR("single_bar");

  companion object {
    fun from(stored: String?): LayoutChoice = entries.firstOrNull { it.stored == stored } ?: STANDARD
  }
}

internal enum class ResetChoice(val stored: String) {
  /** Hidden on a small widget, shown on wider ones, as the iOS widget does. */
  AUTO("auto"),
  SHOW("show"),
  HIDE("hide");

  companion object {
    fun from(stored: String?): ResetChoice = entries.firstOrNull { it.stored == stored } ?: AUTO
  }
}

private const val AGENTS_CHOSEN = "custom"

/** One widget's Edit widget choices. */
internal data class WidgetSettings(
  /** A desktop id, or null for the most recently updated one. */
  val desktop: String? = null,
  /** Whether [agents] picks the rows; otherwise the most used agents do. */
  val chooseAgents: Boolean = false,
  /** Chosen agents in the order they show; kept while the most used are shown, so choosing again starts from it. */
  val agents: List<String> = emptyList(),
  val window: WindowChoice = WindowChoice.BOTH,
  val layout: LayoutChoice = LayoutChoice.STANDARD,
  val reset: ResetChoice = ResetChoice.AUTO
) {
  /** As saved, one string per key; null removes the key. */
  fun stored(): Map<String, String?> =
    mapOf(
      "desktop" to desktop,
      "agentMode" to AGENTS_CHOSEN.takeIf { chooseAgents },
      "agents" to agents.joinToString("\n").ifEmpty { null },
      "window" to window.stored,
      "layout" to layout.stored,
      "reset" to reset.stored
    )

  companion object {
    val KEYS = WidgetSettings().stored().keys

    /** Reads what [stored] wrote; a missing or unknown value, as from an older build, takes its default. */
    fun from(read: (String) -> String?): WidgetSettings =
      WidgetSettings(
        desktop = read("desktop"),
        chooseAgents = read("agentMode") == AGENTS_CHOSEN,
        agents = read("agents")?.split("\n")?.filter { it.isNotEmpty() }?.distinct().orEmpty(),
        window = WindowChoice.from(read("window")),
        layout = LayoutChoice.from(read("layout")),
        reset = ResetChoice.from(read("reset"))
      )
  }
}

internal enum class WidgetWidth { SMALL, MID, WIDE }

/** How a size draws each agent. */
internal enum class RowStyle {
  /** One limit: name and percent over a full-width bar. */
  SINGLE,
  /** Two limits side by side under the name. */
  DOUBLE,
  /** Two limits side by side, after a name column shared by every row. */
  DOUBLE_SIDE,
  /** Single bar, narrow: the icon sits on the title line. */
  BAR_STACKED,
  /** Single bar, wide: an icon tile beside the bar. */
  BAR
}

// A widget this wide has room for a medium layout: the update time moves into the header.
internal const val MID_MIN_WIDTH_DP = 250
// From here two limits fit beside a name column with their reset lines; below, the name gets its own line.
private const val STANDARD_WIDE_MIN_WIDTH_DP = 340
// From here a single bar's caption has room for the agent's other limit at its end.
private const val BAR_WIDE_MIN_WIDTH_DP = 300
// A limit's name this short fits beside the percent, or in a small widget's header: "5h", "7 Tage".
internal const val SHORT_LABEL_LENGTH = 6

/** A width class and how many agents it has room for. */
internal data class WidgetSize(val width: WidgetWidth, val maxProviders: Int)

internal fun rowStyle(width: WidgetWidth, settings: WidgetSettings): RowStyle =
  when {
    settings.layout == LayoutChoice.SINGLE_BAR -> if (width == WidgetWidth.SMALL) RowStyle.BAR_STACKED else RowStyle.BAR
    settings.window != WindowChoice.BOTH -> RowStyle.SINGLE
    width == WidgetWidth.WIDE -> RowStyle.DOUBLE_SIDE
    else -> RowStyle.DOUBLE
  }

internal fun showsReset(width: WidgetWidth, reset: ResetChoice): Boolean =
  reset == ResetChoice.SHOW || (reset == ResetChoice.AUTO && width != WidgetWidth.SMALL)

/** The narrowest widget, in dp, a width class fits. */
internal fun minWidthDp(width: WidgetWidth, layout: LayoutChoice): Int =
  when (width) {
    WidgetWidth.SMALL -> 110
    WidgetWidth.MID -> MID_MIN_WIDTH_DP
    WidgetWidth.WIDE -> if (layout == LayoutChoice.SINGLE_BAR) BAR_WIDE_MIN_WIDTH_DP else STANDARD_WIDE_MIN_WIDTH_DP
  }

// Padding, header and, on a small widget, the update time under the rows.
private fun chromeDp(width: WidgetWidth): Int = if (width == WidgetWidth.SMALL) 62 else 50

// The iOS widget's 2, and 6 on its large size; RemoteViews takes at most 16 sizes in all.
private fun maxRows(width: WidgetWidth): Int =
  when (width) {
    WidgetWidth.SMALL -> 4
    WidgetWidth.MID -> 5
    WidgetWidth.WIDE -> 6
  }

/** A row as tall as its layout draws it, plus the least air between rows. */
private fun rowDp(width: WidgetWidth, settings: WidgetSettings): Int {
  val resets = showsReset(width, settings.reset)
  return when (rowStyle(width, settings)) {
    RowStyle.BAR_STACKED -> 58
    RowStyle.BAR -> 56
    // A small row may carry a long limit name under its bar even without a reset time.
    RowStyle.SINGLE -> if (width == WidgetWidth.SMALL) 58 else if (resets) 56 else 40
    RowStyle.DOUBLE -> if (resets) 70 else 55
    RowStyle.DOUBLE_SIDE -> if (resets) 48 else 36
  }
}

/** The shortest widget, in dp, a size fits. */
internal fun minHeightDp(size: WidgetSize, settings: WidgetSettings): Int =
  if (size.maxProviders == 1) 110 else chromeDp(size.width) + rowDp(size.width, settings) * size.maxProviders

/** Every layout a resizable widget can take. */
internal fun widgetSizes(): List<WidgetSize> =
  WidgetWidth.entries.flatMap { width -> (1..maxRows(width)).map { WidgetSize(width, it) } }

internal fun widgetSizeFor(widthDp: Int, heightDp: Int, settings: WidgetSettings): WidgetSize {
  val width = WidgetWidth.entries.lastOrNull { widthDp >= minWidthDp(it, settings.layout) } ?: WidgetWidth.SMALL
  return WidgetSize(width, ((heightDp - chromeDp(width)) / rowDp(width, settings)).coerceIn(1, maxRows(width)))
}

internal data class UsageWindow(
  val kind: String,
  val label: String,
  val usedPercent: Double,
  val resetsAt: Long?,
  val windowMinutes: Int = 0
)

internal data class UsageProvider(val id: String, val title: String, val updatedAt: Long, val windows: List<UsageWindow>)

internal data class UsageHost(
  val id: String,
  val name: String,
  val online: Boolean,
  val snapshotAt: Long,
  val providers: List<UsageProvider>
)

/** The app's wording in its UI language; English until the app has written once. */
internal class UsageLabels(json: JSONObject?) {
  private val source = json ?: JSONObject()

  private fun text(key: String, fallback: String): String = source.text(key) ?: fallback

  val emptyTitle = text("emptyTitle", "No usage yet")
  val empty = text("empty", "Pair a computer to see agent account usage.")
  val offline = text("offline", "Offline")
  val updatedJustNow = text("updatedJustNow", "Updated just now")
  val updatedAgo = text("updatedAgo", "Updated $SLOT ago")
  val resetsIn = text("resetsIn", "Resets in $SLOT")
  val percentLeft = text("percentLeft", "$SLOT% left")
  /** "% left", what bare numbers count: the phrase without its number reads so in every language. */
  val percentUnit = percentLeft.fill("").trim()
  val minute = text("minute", "${SLOT}m")
  val hour = text("hour", "${SLOT}h")
  val day = text("day", "${SLOT}d")
  val noAgentsTitle = text("noAgentsTitle", "No agents selected")
  val noAgents = text("noAgents", "Choose agents in this widget’s settings.")
  val showUsageFor = text("showUsageFor", "Show usage for")
  val automaticDesktop = text("automaticDesktop", "Most recently updated")
  val agents = text("agents", "Agents")
  val agentsAutomatic = text("agentsAutomatic", "Automatic (most used)")
  val agentsChoose = text("agentsChoose", "Choose")
  val moveUp = text("moveUp", "Move $SLOT up")
  val moveDown = text("moveDown", "Move $SLOT down")
  val usageWindow = text("usageWindow", "Usage window")
  val windowBoth = text("windowBoth", "5h and 7d")
  val limitAutomatic = text("limitAutomatic", "Highest usage")
  val session = text("session", "5h")
  val weekly = text("weekly", "7d")
  val layout = text("layout", "Layout")
  val layoutStandard = text("layoutStandard", "Standard")
  val layoutSingleBar = text("layoutSingleBar", "Single bar")
  val resetTime = text("resetTime", "Reset time")
  val resetAuto = text("resetAuto", "Auto")
  val resetShow = text("resetShow", "Show")
  val resetHide = text("resetHide", "Hide")
  val done = text("done", "Done")
}

internal class UsagePayload(val showRemaining: Boolean, val hosts: List<UsageHost>, val labels: UsageLabels)

internal data class MeterModel(
  val label: String,
  val value: String,
  /** ClipDrawable level, 0 to 10000, of the shown percent (used or left). */
  val level: Int,
  val tone: UsageTone,
  /** "Resets in 1h 13m"; null when the widget hides reset times or the limit has none ahead. */
  val resets: String? = null,
  /** "1h 13m", for a column too narrow for [resets]. */
  val resetsBrief: String? = null
)

/** One drawn row: an agent's limit on its bar. */
internal data class RowModel(
  val id: String,
  val title: String,
  val meter: MeterModel,
  /** The agent's other limit: the second column, or quiet text at the end of a single bar's caption. */
  val second: MeterModel? = null,
  /** The limit's name beside the percent, where the header doesn't name it for every row. */
  val label: String? = null,
  /** The line under a single bar. */
  val caption: String? = null
)

internal data class WidgetModel(
  val hostId: String,
  val hostName: String,
  val online: Boolean,
  val stale: Boolean,
  val updated: String,
  val style: RowStyle,
  /** Named once in the header for every row: a small widget's one limit, and "% left" over bare numbers. */
  val note: String?,
  /** Empty when agents are chosen and none is picked. */
  val rows: List<RowModel>
)

private fun JSONObject.text(key: String): String? = if (isNull(key)) null else optString(key).takeIf { it.isNotEmpty() }

private fun JSONArray?.objects(): List<JSONObject> =
  if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }

private fun parseWindow(json: JSONObject): UsageWindow? {
  val used = json.optDouble("usedPercent")
  if (!used.isFinite()) {
    return null
  }
  val resetsAt = if (json.isNull("resetsAt")) null else json.optLong("resetsAt")
  return UsageWindow(json.text("kind") ?: "", json.text("label") ?: "", used, resetsAt, json.optInt("windowMinutes"))
}

private fun parseProvider(json: JSONObject): UsageProvider? {
  val id = json.text("id") ?: return null
  val windows = json.optJSONArray("windows").objects().mapNotNull(::parseWindow)
  return if (windows.isEmpty()) null else UsageProvider(id, json.text("title") ?: id, json.optLong("updatedAt"), windows)
}

private fun parseHost(json: JSONObject): UsageHost? {
  val id = json.text("id") ?: return null
  val providers = json.optJSONArray("providers").objects().mapNotNull(::parseProvider)
  return if (providers.isEmpty()) {
    null
  } else {
    UsageHost(id, json.text("name") ?: id, json.optBoolean("online"), json.optLong("snapshotAt"), providers)
  }
}

/** The stored payload, skipping malformed entries; null when unreadable or from an unknown version. */
internal fun parseUsagePayload(json: String?): UsagePayload? {
  if (json.isNullOrBlank()) {
    return null
  }
  val root =
    try {
      JSONObject(json)
    } catch (_: JSONException) {
      return null
    }
  if (root.optInt("version") != PAYLOAD_VERSION) {
    return null
  }
  return UsagePayload(
    showRemaining = root.optString("display") == "remaining",
    hosts = root.optJSONArray("hosts").objects().mapNotNull(::parseHost),
    labels = UsageLabels(root.optJSONObject("labels"))
  )
}

private fun hasReset(window: UsageWindow, now: Long): Boolean = window.resetsAt != null && window.resetsAt <= now

// As the app's usageAfterReset(): 0% from a limit's reset until its next reading.
private fun usedNow(window: UsageWindow, now: Long): Double = if (hasReset(window, now)) 0.0 else window.usedPercent

// As desktop's getTightestUsageSection(): a running limit beats an equal one whose reset passed.
private fun byUse(now: Long): Comparator<UsageWindow> = compareBy({ usedNow(it, now) }, { !hasReset(it, now) })

private fun peak(provider: UsageProvider, now: Long): Double = provider.windows.maxOf { usedNow(it, now) }

/** 5h first, then weekly unless a model or pool limit (Fable, monthly, a pool) is the one closer to running out. */
internal fun orderWindows(windows: List<UsageWindow>, now: Long): List<UsageWindow> {
  val session = windows.firstOrNull { it.kind == SESSION }
  val weekly = windows.firstOrNull { it.kind == WEEKLY }
  val byUse = byUse(now)
  val promoted =
    windows
      .filter { it.kind != SESSION && it.kind != WEEKLY }
      .maxWithOrNull(byUse)
      ?.takeIf { weekly == null || byUse.compare(it, weekly) >= 0 || usedNow(it, now) >= PROMOTE_PERCENT }
  val lead = listOfNotNull(session, promoted ?: weekly)
  return lead + windows.filter { window -> lead.none { it === window } }.sortedWith(byUse.reversed())
}

/** The limits one agent shows, the first on the bar. */
internal fun pickWindows(windows: List<UsageWindow>, choice: WindowChoice, count: Int, now: Long): List<UsageWindow> {
  // A pool of the same length counts too, so 5h or 7d also leads for pool-only agents.
  val (pinnedKind, pinnedMinutes) =
    when (choice) {
      WindowChoice.BOTH -> {
        // 5h then 7d keep their columns, as on iOS; an agent missing one fills up with its most used limits.
        val lead = listOfNotNull(windows.firstOrNull { it.kind == SESSION }, windows.firstOrNull { it.kind == WEEKLY })
        return (lead + windows.filter { window -> lead.none { it === window } }.sortedWith(byUse(now).reversed())).take(count)
      }
      // The limit closest to running out leads at every size, since the first one gets the bar; the rest follow in
      // the usual order, so 5h stays in sight.
      WindowChoice.HIGHEST -> {
        val lead = windows.maxWithOrNull(byUse(now)) ?: return emptyList()
        return (listOf(lead) + orderWindows(windows, now).filter { it !== lead }).take(count)
      }
      WindowChoice.SESSION -> SESSION to SESSION_MINUTES
      WindowChoice.WEEKLY -> WEEKLY to WEEKLY_MINUTES
    }
  return orderWindows(windows, now)
    .sortedBy { if (it.kind == pinnedKind || (it.kind == BUCKET && it.windowMinutes == pinnedMinutes)) 0 else 1 }
    .take(count)
}

/** The app's levels: getUsageHealthTone() in usage-percentage-display.ts. */
internal fun usageTone(usedPercent: Int): UsageTone =
  when {
    usedPercent >= 90 -> UsageTone.RED
    usedPercent >= 80 -> UsageTone.AMBER
    else -> UsageTone.GREEN
  }

/** Puts a number, a duration or a name in a template's slot. */
internal fun String.fill(value: String): String = replace(SLOT, value)

/** The Usage tab's "3h 51m", floored to whole units. */
internal fun formatDuration(ms: Long, labels: UsageLabels): String {
  val totalMinutes = ms / MINUTE_MS
  if (totalMinutes < 60) {
    return labels.minute.fill(totalMinutes.toString())
  }
  val hours = totalMinutes / 60
  val minutes = totalMinutes % 60
  if (hours >= 24) {
    val days = labels.day.fill((hours / 24).toString())
    return if (hours % 24 > 0) "$days ${labels.hour.fill((hours % 24).toString())}" else days
  }
  val wholeHours = labels.hour.fill(hours.toString())
  return if (minutes > 0) "$wholeHours ${labels.minute.fill(minutes.toString())}" else wholeHours
}

internal fun formatUpdated(updatedAt: Long, now: Long, labels: UsageLabels): String {
  val delta = now - updatedAt
  if (delta < MINUTE_MS) {
    return labels.updatedJustNow
  }
  val minutes = delta / MINUTE_MS
  val ago =
    when {
      minutes < 60 -> labels.minute.fill(minutes.toString())
      minutes < 24 * 60 -> labels.hour.fill((minutes / 60).toString())
      else -> labels.day.fill((minutes / (24 * 60)).toString())
    }
  return labels.updatedAgo.fill(ago)
}

internal fun meterFor(window: UsageWindow, payload: UsagePayload, resets: Boolean, bare: Boolean, now: Long): MeterModel {
  val used = usedNow(window, now).roundToInt().coerceIn(0, 100)
  val shown = if (payload.showRemaining) 100 - used else used
  val labels = payload.labels
  // Under a minute still reads "1m", not "0m".
  val duration = window.resetsAt?.takeIf { resets && it > now }?.let { formatDuration(max(it - now, MINUTE_MS), labels) }
  return MeterModel(
    label = window.label,
    value = if (payload.showRemaining && !bare) labels.percentLeft.fill(shown.toString()) else "$shown%",
    level = shown * 100,
    tone = usageTone(used),
    resets = duration?.let { labels.resetsIn.fill(it) },
    resetsBrief = duration
  )
}

/** The chosen desktop, or the most recently updated one when it is automatic or no longer paired. */
internal fun pickHost(hosts: List<UsageHost>, desktopId: String?): UsageHost? =
  hosts.firstOrNull { it.id == desktopId } ?: hosts.maxByOrNull { it.snapshotAt }

private fun pickProviders(host: UsageHost, settings: WidgetSettings, max: Int, now: Long): List<UsageProvider> {
  // The most used agents that fit, in the Usage tab's order so rows don't reshuffle as numbers move, as on iOS.
  val top = host.providers.sortedByDescending { peak(it, now) }.take(max)
  val mostUsed = host.providers.filter { it in top }
  if (!settings.chooseAgents) {
    return mostUsed
  }
  if (settings.agents.isEmpty()) {
    return emptyList()
  }
  val chosen = settings.agents.mapNotNull { id -> host.providers.firstOrNull { it.id == id } }
  // Chosen agents this desktop doesn't report, as after picking another desktop, give way to the most used, as on iOS.
  return chosen.take(max).ifEmpty { mostUsed }
}

private fun caption(vararg parts: String?): String? = parts.filter { !it.isNullOrEmpty() }.joinToString(" · ").ifEmpty { null }

/**
 * What one widget shows now; null shows the empty state. [bare] writes "58%" for "58% left" and names "% left" once in
 * the header: always on a small widget, where the phrase would push a limit's name out of its column.
 */
internal fun buildWidgetModel(
  payload: UsagePayload,
  settings: WidgetSettings,
  size: WidgetSize,
  now: Long,
  bare: Boolean = size.width == WidgetWidth.SMALL
): WidgetModel? {
  val host = pickHost(payload.hosts, settings.desktop) ?: return null
  val providers = pickProviders(host, settings, size.maxProviders, now)
  val style = rowStyle(size.width, settings)
  val resets = showsReset(size.width, settings.reset)
  val wide = size.width == WidgetWidth.WIDE
  // A single bar with room to spare gives each of an agent's two limits a row and a bar of its own.
  val split = providers.size * 2 <= size.maxProviders
  val count =
    when (style) {
      RowStyle.SINGLE -> 1
      RowStyle.DOUBLE, RowStyle.DOUBLE_SIDE -> 2
      RowStyle.BAR_STACKED, RowStyle.BAR -> if (wide || split) 2 else 1
    }
  val metered =
    providers.map { provider ->
      provider to pickWindows(provider.windows, settings.window, count, now).map { meterFor(it, payload, resets, bare, now) }
    }
  // One limit for every row is named once in a small widget's header; mixed limits are named on each row.
  val shared =
    metered.map { it.second.first().label }.distinct().singleOrNull()?.takeIf {
      style == RowStyle.SINGLE && size.width == WidgetWidth.SMALL && it.isNotEmpty() && it.length <= SHORT_LABEL_LENGTH
    }
  val rows =
    metered.flatMap { (provider, meters) ->
      val lead = meters.first()
      when (style) {
        RowStyle.SINGLE -> {
          // A name too long to sit beside the percent of a narrow row moves under the bar.
          val beside = size.width != WidgetWidth.SMALL || lead.label.length <= SHORT_LABEL_LENGTH
          listOf(
            RowModel(
              provider.id,
              provider.title,
              lead,
              label = lead.label.takeIf { shared == null && beside && it.isNotEmpty() },
              caption = caption(lead.label.takeIf { shared == null && !beside }, lead.resets)
            )
          )
        }
        RowStyle.DOUBLE, RowStyle.DOUBLE_SIDE -> listOf(RowModel(provider.id, provider.title, lead, second = meters.getOrNull(1)))
        RowStyle.BAR_STACKED, RowStyle.BAR ->
          (if (split) meters else listOf(lead)).map { meter ->
            RowModel(
              provider.id,
              provider.title,
              meter,
              second = meters.getOrNull(1).takeIf { wide && !split },
              caption = caption(meter.label, meter.resets)
            )
          }
      }
    }
  // Dated and dimmed by the agents shown; a clock behind the desktop's never reads as the future.
  val newest = minOf(now, providers.maxOfOrNull { it.updatedAt } ?: now)
  return WidgetModel(
    hostId = host.id,
    hostName = host.name,
    online = host.online,
    stale = now - newest > STALE_AFTER_MS,
    updated = formatUpdated(newest, now, payload.labels),
    style = style,
    note = caption(shared, payload.labels.percentUnit.takeIf { bare && payload.showRemaining }),
    rows = rows
  )
}

/** When a widget next changes on its own: an agent going stale, a window resetting, or its times ticking. */
internal fun nextRefreshAt(payload: UsagePayload, now: Long): Long? {
  val providers = payload.hosts.flatMap { it.providers }
  if (providers.isEmpty()) {
    return null
  }
  val boundary =
    providers
      .flatMap { provider -> listOf(provider.updatedAt + STALE_AFTER_MS + 1) + provider.windows.mapNotNull { it.resetsAt } }
      .filter { it > now }
      .minOrNull()
  // Minutes matter while numbers are fresh; later the half-hourly system update keeps times close enough.
  val fresh = now - providers.maxOf { it.updatedAt } <= STALE_AFTER_MS
  val tick = if (fresh) now + 10 * MINUTE_MS else null
  return listOfNotNull(boundary, tick).minOrNull()
}
