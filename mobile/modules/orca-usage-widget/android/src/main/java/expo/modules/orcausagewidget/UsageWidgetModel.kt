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

internal enum class UsageTone { GREEN, AMBER, RED, MUTED }

/** Which limit leads each agent's row; stored per widget. */
internal enum class WindowChoice(val stored: String) {
  AUTOMATIC("auto"),
  SESSION("session"),
  WEEKLY("weekly");

  companion object {
    fun from(stored: String?): WindowChoice = entries.firstOrNull { it.stored == stored } ?: AUTOMATIC
  }
}

// Below this a row can't fit an icon tile beside "5h · Resets in 2d 23h", so the icon moves onto the title line.
internal const val WIDE_MIN_WIDTH_DP = 250
// From here the caption line has room for the agent's other limit at its end.
internal const val SECOND_LIMIT_MIN_WIDTH_DP = 300
private const val WIDE_CHROME_DP = 50
private const val WIDE_ROW_DP = 56
private const val STACKED_CHROME_DP = 62
private const val STACKED_ROW_DP = 58

/** A layout and how many rows it has room for; rows are as tall as the layouts draw them, plus the least air between them. */
internal data class WidgetSize(val stacked: Boolean, val maxProviders: Int, val fitsSecond: Boolean = !stacked) {
  /** With room to spare, each of an agent's two limits gets a row and a bar of its own. */
  fun splits(providerCount: Int): Boolean = providerCount * 2 <= maxProviders

  /** Two limits per agent where they fit: a row each, or the second at the end of the first's caption. */
  fun meters(providerCount: Int): Int = if (fitsSecond || splits(providerCount)) 2 else 1

  /** The narrowest widget, in dp, this layout fits. */
  val minWidthDp: Int
    get() =
      when {
        stacked -> 110
        fitsSecond -> SECOND_LIMIT_MIN_WIDTH_DP
        else -> WIDE_MIN_WIDTH_DP
      }

  /** The smallest widget, in dp, this layout fits. */
  val minHeightDp: Int
    get() =
      when {
        maxProviders == 1 -> 110
        stacked -> STACKED_CHROME_DP + STACKED_ROW_DP * maxProviders
        else -> WIDE_CHROME_DP + WIDE_ROW_DP * maxProviders
      }

  companion object {
    /** Every layout a resizable widget can take: up to 4 rows when narrow, 5 when wide. */
    val ALL: List<WidgetSize> =
      (1..4).map { WidgetSize(true, it) } +
        listOf(false, true).flatMap { second -> (1..5).map { WidgetSize(false, it, fitsSecond = second) } }

    fun forDp(widthDp: Int, heightDp: Int): WidgetSize =
      if (widthDp < WIDE_MIN_WIDTH_DP) {
        WidgetSize(true, ((heightDp - STACKED_CHROME_DP) / STACKED_ROW_DP).coerceIn(1, 4))
      } else {
        WidgetSize(
          stacked = false,
          maxProviders = ((heightDp - WIDE_CHROME_DP) / WIDE_ROW_DP).coerceIn(1, 5),
          fitsSecond = widthDp >= SECOND_LIMIT_MIN_WIDTH_DP
        )
      }
  }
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
  val minute = text("minute", "${SLOT}m")
  val hour = text("hour", "${SLOT}h")
  val day = text("day", "${SLOT}d")
  val showUsageFor = text("showUsageFor", "Show usage for")
  val automaticDesktop = text("automaticDesktop", "Most recently updated")
  val limit = text("limit", "Limit")
  val limitAutomatic = text("limitAutomatic", "Highest usage")
  val session = text("session", "5h")
  val weekly = text("weekly", "7d")
  val done = text("done", "Done")
}

internal class UsagePayload(val showRemaining: Boolean, val hosts: List<UsageHost>, val labels: UsageLabels)

internal data class MeterModel(
  val label: String,
  val value: String,
  /** ClipDrawable level, 0 to 10000, of the shown percent (used or left). */
  val level: Int,
  val tone: UsageTone,
  val resets: String?
)

internal data class ProviderModel(val id: String, val title: String, val meters: List<MeterModel>)

internal data class WidgetModel(
  val hostId: String,
  val hostName: String,
  val online: Boolean,
  val stale: Boolean,
  val updated: String,
  val providers: List<ProviderModel>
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

// A window past its reset no longer holds the saved number.
private fun isCurrent(window: UsageWindow, now: Long): Boolean = window.resetsAt == null || window.resetsAt > now

private fun activeUsed(window: UsageWindow, now: Long): Double = if (isCurrent(window, now)) window.usedPercent else -1.0

private fun peak(provider: UsageProvider, now: Long): Double = provider.windows.maxOf { activeUsed(it, now) }

/** 5h first, then weekly unless a model or pool limit (Fable, monthly, a pool) is the one closer to running out. */
internal fun orderWindows(windows: List<UsageWindow>, choice: WindowChoice, now: Long): List<UsageWindow> {
  val session = windows.firstOrNull { it.kind == SESSION }
  val weekly = windows.firstOrNull { it.kind == WEEKLY }
  val weeklyUsed = weekly?.let { activeUsed(it, now) } ?: -1.0
  val promoted =
    windows
      .filter { it.kind != SESSION && it.kind != WEEKLY && isCurrent(it, now) }
      .maxByOrNull { it.usedPercent }
      ?.takeIf { it.usedPercent >= weeklyUsed || it.usedPercent >= PROMOTE_PERCENT }
  val lead = listOfNotNull(session, promoted ?: weekly)
  val automatic = lead + windows.filter { window -> lead.none { it === window } }.sortedByDescending { activeUsed(it, now) }
  // A pool of the same length counts too, so 5h or 7d also leads for pool-only agents.
  val (pinnedKind, pinnedMinutes) =
    when (choice) {
      WindowChoice.AUTOMATIC -> return automatic
      WindowChoice.SESSION -> SESSION to SESSION_MINUTES
      WindowChoice.WEEKLY -> WEEKLY to WEEKLY_MINUTES
    }
  return automatic.sortedBy {
    if (it.kind == pinnedKind || (it.kind == BUCKET && it.windowMinutes == pinnedMinutes)) 0 else 1
  }
}

/** The limit closest to running out leads, since the first one gets the bar; a pinned 5h or 7d keeps its place. */
internal fun pickWindows(windows: List<UsageWindow>, choice: WindowChoice, count: Int, now: Long): List<UsageWindow> =
  when {
    choice != WindowChoice.AUTOMATIC -> orderWindows(windows, choice, now).take(count)
    count == 1 -> listOfNotNull(windows.maxByOrNull { activeUsed(it, now) })
    else -> orderWindows(windows, choice, now).take(count).sortedByDescending { activeUsed(it, now) }
  }

internal fun usageTone(usedPercent: Int): UsageTone =
  when {
    usedPercent >= 80 -> UsageTone.RED
    usedPercent >= 60 -> UsageTone.AMBER
    else -> UsageTone.GREEN
  }

private fun String.fill(value: String): String = replace(SLOT, value)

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

internal fun meterFor(window: UsageWindow, payload: UsagePayload, now: Long): MeterModel {
  if (!isCurrent(window, now)) {
    return MeterModel(window.label, "—", 0, UsageTone.MUTED, null)
  }
  val used = window.usedPercent.roundToInt().coerceIn(0, 100)
  val shown = if (payload.showRemaining) 100 - used else used
  val labels = payload.labels
  return MeterModel(
    label = window.label,
    value = if (payload.showRemaining) labels.percentLeft.fill(shown.toString()) else "$shown%",
    level = shown * 100,
    tone = usageTone(used),
    // Under a minute still reads "1m", not "0m".
    resets = window.resetsAt?.let { labels.resetsIn.fill(formatDuration(max(it - now, MINUTE_MS), labels)) }
  )
}

/** The chosen desktop, or the most recently updated one when it is automatic or no longer paired. */
internal fun pickHost(hosts: List<UsageHost>, desktopId: String?): UsageHost? =
  hosts.firstOrNull { it.id == desktopId } ?: hosts.maxByOrNull { it.snapshotAt }

/** What one widget shows now; null shows the empty state. */
internal fun buildWidgetModel(
  payload: UsagePayload,
  desktopId: String?,
  choice: WindowChoice,
  size: WidgetSize,
  now: Long
): WidgetModel? {
  val host = pickHost(payload.hosts, desktopId) ?: return null
  // Most used agents first; ties keep the Usage tab's order.
  val providers = host.providers.sortedByDescending { peak(it, now) }.take(size.maxProviders)
  val meters = size.meters(providers.size)
  // Dated and dimmed by the agents shown; a clock behind the desktop's never reads as the future.
  val newest = minOf(now, providers.maxOf { it.updatedAt })
  return WidgetModel(
    hostId = host.id,
    hostName = host.name,
    online = host.online,
    stale = now - newest > STALE_AFTER_MS,
    updated = formatUpdated(newest, now, payload.labels),
    providers =
      providers.map { provider ->
        ProviderModel(
          provider.id,
          provider.title,
          pickWindows(provider.windows, choice, meters, now).map { meterFor(it, payload, now) }
        )
      }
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
