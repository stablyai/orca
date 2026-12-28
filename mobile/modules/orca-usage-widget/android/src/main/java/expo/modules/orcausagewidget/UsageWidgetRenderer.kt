package expo.modules.orcausagewidget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.graphics.Paint
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.util.SizeF
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import kotlin.math.ceil

// The Usage tab, as the iOS widget links it; the app adds &host= handling (MobileHomeScreen).
internal const val USAGE_LINK = "orca:///?tab=usage"

// AgentIcons.tsx marks as vectors; other providers use the app's bundled favicons, the rest a letter tile.
private val PROVIDER_ICONS =
  mapOf(
    "claude" to R.drawable.orca_usage_widget_claude,
    "codex" to R.drawable.orca_usage_widget_codex,
    "opencode-go" to R.drawable.orca_usage_widget_opencode_go,
    "antigravity" to R.drawable.orca_usage_widget_antigravity,
    "copilot" to R.drawable.orca_usage_widget_copilot,
    "cursor" to R.drawable.orca_usage_widget_cursor,
    "grok" to R.drawable.orca_usage_widget_grok,
    "kimi" to R.drawable.orca_usage_widget_kimi,
    "muse" to R.drawable.orca_usage_widget_muse,
    "zcode" to R.drawable.orca_usage_widget_zcode
  )

internal fun providerIcon(id: String): Int? = PROVIDER_ICONS[id]

// Static scale drawables per tone: tinting a bar remotely needs API 31.
private val TONE_FILLS =
  mapOf(
    UsageTone.GREEN to R.drawable.orca_usage_widget_fill_green,
    UsageTone.AMBER to R.drawable.orca_usage_widget_fill_amber,
    UsageTone.RED to R.drawable.orca_usage_widget_fill_red
  )

// What the layouts spend on padding and gaps, in dp, for sizing text to the room a size surely has.
private const val SMALL_PADDING_DP = 28
private const val MEDIUM_PADDING_DP = 32
private const val COLUMN_GAP_DP = 10
// Icon, its gap, and the gap before the first column of a row with a name column.
private const val NAME_CHROME_DP = 35
private const val MAX_NAME_DP = 100f
private const val TEXT_SLACK_DP = 3
// A small widget is at least this wide on common launcher grids; the size itself only promises 110dp.
private const val SMALL_WIDTH_DP = 150
// Between a limit's name and its percent.
private const val VALUE_GAP_DP = 4
// Their text sizes in orca_usage_widget_meter.xml.
private const val LABEL_SP = 11f
private const val VALUE_SP = 13f
// What the header needs beside its texts: the offline dot, the gaps, and a few letters of the desktop's name.
private const val HEADER_ROOM_DP = 60

/** Draws one widget from the stored payload; colors come from resources so light and dark follow the system. */
internal object UsageWidgetRenderer {
  fun render(context: Context, manager: AppWidgetManager, widgetId: Int, payload: UsagePayload?, now: Long) {
    val settings = UsageWidgetStore.settings(context, widgetId)
    val views =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        // The launcher picks the largest layout that fits as the widget is resized, without waking the app.
        RemoteViews(
          widgetSizes().associate { size ->
            SizeF(minWidthDp(size.width, settings.layout).toFloat(), minHeightDp(size, settings).toFloat()) to
              build(context, widgetId, payload, settings, size, now)
          }
        )
      } else {
        // Before API 31 the provider redraws on resize: portrait is min width x max height, landscape the reverse.
        val options = manager.getAppWidgetOptions(widgetId)
        // Unknown before the launcher reports a size: the picker entry's own width, two cells tall.
        val placedWidth = manager.getAppWidgetInfo(widgetId)?.let { (it.minWidth / context.resources.displayMetrics.density).toInt() } ?: MID_MIN_WIDTH_DP
        fun sizeFor(widthKey: String, heightKey: String): WidgetSize {
          val width = options.getInt(widthKey)
          return if (width == 0) widgetSizeFor(placedWidth, 180, settings) else widgetSizeFor(width, options.getInt(heightKey), settings)
        }
        RemoteViews(
          build(context, widgetId, payload, settings, sizeFor(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT), now),
          build(context, widgetId, payload, settings, sizeFor(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT), now)
        )
      }
    manager.updateAppWidget(widgetId, views)
  }

  private fun build(context: Context, widgetId: Int, payload: UsagePayload?, settings: WidgetSettings, size: WidgetSize, now: Long): RemoteViews {
    var model = payload?.let { buildWidgetModel(it, settings, size, now) }
    val contentDp = contentDp(context, widgetId, size, settings)
    var columns = model?.let { columnsFor(context, it, contentDp) }
    if (payload != null && columns != null && columns.fit < 1) {
      // A wider widget writes "58% left" on each limit unless that would squeeze a limit's name out.
      model = buildWidgetModel(payload, settings, size, now, bare = true)
      columns = model?.let { columnsFor(context, it, contentDp) }
    }
    val views =
      when {
        payload == null || model == null -> emptyViews(context, payload?.labels?.emptyTitle, payload?.labels?.empty)
        model.rows.isEmpty() -> emptyViews(context, payload.labels.noAgentsTitle, payload.labels.noAgents)
        else -> usageViews(context, payload, model, size, contentDp, columns)
      }
    views.setOnClickPendingIntent(android.R.id.background, openUsage(context, widgetId, model?.hostId))
    return views
  }

  private fun emptyViews(context: Context, title: String?, body: String?): RemoteViews =
    RemoteViews(context.packageName, R.layout.orca_usage_widget_empty).apply {
      setTextViewText(R.id.orca_usage_widget_empty_title, title ?: context.getString(R.string.orca_usage_widget_label))
      setTextViewText(R.id.orca_usage_widget_empty_body, body ?: context.getString(R.string.orca_usage_widget_open_app))
    }

  private fun usageViews(context: Context, payload: UsagePayload, model: WidgetModel, size: WidgetSize, contentDp: Int, columns: Columns?): RemoteViews {
    val small = size.width == WidgetWidth.SMALL
    val views = RemoteViews(context.packageName, if (small) R.layout.orca_usage_widget_small else R.layout.orca_usage_widget_medium)
    views.setTextViewText(R.id.orca_usage_widget_host, model.hostName)
    // A wider header ends with the update time, so the note leads it there.
    val end = if (small) model.note else listOfNotNull(model.note, model.updated).joinToString(" · ")
    // Where the note leaves the desktop's name no room beside "Offline", the dot stands for the word.
    val textPx = listOfNotNull(payload.labels.offline, end).map { textWidth(context, it, 11f, medium = false) }.sum()
    val dotOnly = model.note != null && textPx > (contentDp - HEADER_ROOM_DP) * context.resources.displayMetrics.density
    views.setTextViewText(R.id.orca_usage_widget_offline, if (dotOnly) "" else payload.labels.offline)
    views.setContentDescription(R.id.orca_usage_widget_offline, payload.labels.offline)
    views.setViewVisibility(R.id.orca_usage_widget_offline, if (model.online) View.GONE else View.VISIBLE)
    if (small) {
      views.text(R.id.orca_usage_widget_note, end)
      views.setTextViewText(R.id.orca_usage_widget_updated, model.updated)
    } else {
      views.setTextViewText(R.id.orca_usage_widget_updated, end)
    }
    // Stale rows go in the container that is translucent in XML: RemoteViews can't set a view's alpha.
    val rows = if (model.stale) R.id.orca_usage_widget_rows_dim else R.id.orca_usage_widget_rows
    views.setViewVisibility(R.id.orca_usage_widget_rows, if (model.stale) View.GONE else View.VISIBLE)
    views.setViewVisibility(R.id.orca_usage_widget_rows_dim, if (model.stale) View.VISIBLE else View.GONE)
    // A launcher re-applies an update onto the views it already shows, where addView would append.
    views.removeAllViews(R.id.orca_usage_widget_rows)
    views.removeAllViews(R.id.orca_usage_widget_rows_dim)
    for (row in model.rows) {
      views.addView(rows, rowViews(context, model.style, row, columns))
    }
    // Rows share the height left over. With room for two or more rows to spare, unseen rows take their share,
    // so a few agents in a tall widget sit together under the header, as on iOS, instead of drifting apart.
    repeat(size.maxProviders - model.rows.size - 1) {
      views.addView(rows, rowViews(context, model.style, model.rows.last(), columns).apply { setViewVisibility(R.id.orca_usage_widget_row, View.INVISIBLE) })
    }
    return views
  }

  /** The width between a widget's paddings, in dp, that text can count on. */
  private fun contentDp(context: Context, widgetId: Int, size: WidgetSize, settings: WidgetSettings): Int {
    if (size.width != WidgetWidth.SMALL) {
      return minWidthDp(size.width, settings.layout) - MEDIUM_PADDING_DP
    }
    // Two columns are tight here, so they fit the placed width; a resize redraws.
    val placed = AppWidgetManager.getInstance(context)?.getAppWidgetOptions(widgetId)?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH) ?: 0
    val known = placed in minWidthDp(size.width, settings.layout) until MID_MIN_WIDTH_DP
    return (if (known) placed else SMALL_WIDTH_DP) - SMALL_PADDING_DP
  }

  /**
   * How two side-by-side limits share a row: one name column for every row, reset times that surely fit, and how far
   * a limit's name and percent must shrink to both show.
   */
  private class Columns(val namePx: Int?, val brief: Boolean, val fit: Float)

  private fun columnsFor(context: Context, model: WidgetModel, contentDp: Int): Columns? {
    if (model.rows.isEmpty() || (model.style != RowStyle.DOUBLE && model.style != RowStyle.DOUBLE_SIDE)) {
      return null
    }
    val density = context.resources.displayMetrics.density
    val side = model.style == RowStyle.DOUBLE_SIDE
    // Only as wide as the longest name shown, so the limits keep room for their reset line.
    val nameDp = if (side) minOf(MAX_NAME_DP, ceil(model.rows.maxOf { textWidth(context, it.title, 14f, medium = true) } / density)) else 0f
    val columnPx = (contentDp - (if (side) nameDp + NAME_CHROME_DP else 0f) - COLUMN_GAP_DP) / 2 * density
    // Every row words its reset the same way: the full phrase where each fits its column, else the time alone.
    val resets = model.rows.flatMap { listOfNotNull(it.meter.resets, it.second?.resets) }
    // A pool's long name is cut in any case; an agent's only limit has the whole row.
    val pairs = model.rows.flatMap { row -> row.second?.let { listOf(row.meter, it) }.orEmpty() }.filter { it.label.length <= SHORT_LABEL_LENGTH }
    val widest = pairs.maxOfOrNull { textWidth(context, it.label, LABEL_SP, medium = false) + textWidth(context, it.value, VALUE_SP, medium = true) }
    return Columns(
      namePx = if (side) ceil(nameDp * density).toInt() else null,
      brief = resets.any { textWidth(context, it, 11f, medium = false) > columnPx },
      fit = widest?.let { minOf(1f, (columnPx - VALUE_GAP_DP * density) / it) } ?: 1f
    )
  }

  // The provider measures with the fonts and font scale the launcher draws with; a TextView lays the same text
  // out a little wider than a bare Paint measures it, hence the slack.
  private fun textWidth(context: Context, text: String, sp: Float, medium: Boolean): Float =
    Paint(Paint.ANTI_ALIAS_FLAG).apply {
      textSize = spPx(context, sp)
      typeface = Typeface.create(if (medium) "sans-serif-medium" else "sans-serif", Typeface.NORMAL)
    }.measureText(text) + TEXT_SLACK_DP * context.resources.displayMetrics.density

  private fun spPx(context: Context, sp: Float): Float = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, sp, context.resources.displayMetrics)

  private fun RemoteViews.text(viewId: Int, text: String?) {
    setTextViewText(viewId, text.orEmpty())
    setViewVisibility(viewId, if (text.isNullOrEmpty()) View.GONE else View.VISIBLE)
  }

  private fun RemoteViews.bar(meter: MeterModel) {
    setTextViewText(R.id.orca_usage_widget_value, meter.value)
    setImageViewResource(R.id.orca_usage_widget_fill, TONE_FILLS.getValue(meter.tone))
    setInt(R.id.orca_usage_widget_fill, "setImageLevel", meter.level)
  }

  private fun rowViews(context: Context, style: RowStyle, row: RowModel, columns: Columns?): RemoteViews {
    val layout =
      when (style) {
        RowStyle.SINGLE -> R.layout.orca_usage_widget_row_single
        RowStyle.DOUBLE -> R.layout.orca_usage_widget_row_double
        RowStyle.DOUBLE_SIDE -> R.layout.orca_usage_widget_row_double_side
        RowStyle.BAR_STACKED -> R.layout.orca_usage_widget_row_stacked
        RowStyle.BAR -> R.layout.orca_usage_widget_row
      }
    return RemoteViews(context.packageName, layout).apply {
      setTextViewText(R.id.orca_usage_widget_title, row.title)
      val icon = providerIcon(row.id)
      if (icon != null) {
        setImageViewResource(R.id.orca_usage_widget_icon, icon)
        setViewVisibility(R.id.orca_usage_widget_letter, View.GONE)
      } else {
        setViewVisibility(R.id.orca_usage_widget_icon, View.GONE)
        setTextViewText(R.id.orca_usage_widget_letter, row.title.take(1).uppercase())
      }
      if (columns != null) {
        columns.namePx?.let { setInt(R.id.orca_usage_widget_title, "setWidth", it) }
        // An agent with one limit gets the whole row: the columns share the width by weight.
        for (meter in listOfNotNull(row.meter, row.second)) {
          addView(
            R.id.orca_usage_widget_meters,
            RemoteViews(context.packageName, R.layout.orca_usage_widget_meter).apply {
              setTextViewText(R.id.orca_usage_widget_label, meter.label)
              bar(meter)
              if (columns.fit < 1) {
                setTextViewTextSize(R.id.orca_usage_widget_label, TypedValue.COMPLEX_UNIT_PX, spPx(context, LABEL_SP) * columns.fit)
                setTextViewTextSize(R.id.orca_usage_widget_value, TypedValue.COMPLEX_UNIT_PX, spPx(context, VALUE_SP) * columns.fit)
              }
              text(R.id.orca_usage_widget_caption, if (columns.brief) meter.resetsBrief else meter.resets)
            }
          )
        }
        return@apply
      }
      bar(row.meter)
      text(R.id.orca_usage_widget_caption, row.caption)
      if (style == RowStyle.SINGLE) {
        text(R.id.orca_usage_widget_label, row.label)
      }
      // A single bar's other limit, as quiet text where the caption has room.
      row.second?.let { second ->
        setTextViewText(R.id.orca_usage_widget_second_label, second.label)
        setTextViewText(R.id.orca_usage_widget_second_value, second.value)
        setViewVisibility(R.id.orca_usage_widget_second, View.VISIBLE)
      }
    }
  }

  // One request code per widget, so each keeps its own desktop in the link.
  private fun openUsage(context: Context, widgetId: Int, hostId: String?): PendingIntent {
    val uri = Uri.parse(USAGE_LINK).buildUpon().apply { if (hostId != null) appendQueryParameter("host", hostId) }.build()
    val intent = Intent(Intent.ACTION_VIEW, uri).setPackage(context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return PendingIntent.getActivity(context, widgetId, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }
}
