package expo.modules.orcausagewidget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews

// The Usage tab, as the iOS widget links it; the app adds &host= handling (MobileHomeScreen).
private const val USAGE_LINK = "orca:///?tab=usage"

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

// Static scale drawables per tone: tinting a bar remotely needs API 31.
private val TONE_FILLS =
  mapOf(
    UsageTone.GREEN to R.drawable.orca_usage_widget_fill_green,
    UsageTone.AMBER to R.drawable.orca_usage_widget_fill_amber,
    UsageTone.RED to R.drawable.orca_usage_widget_fill_red,
    UsageTone.MUTED to R.drawable.orca_usage_widget_fill_muted
  )

/** Draws one widget from the stored payload; colors come from resources so light and dark follow the system. */
internal object UsageWidgetRenderer {
  fun render(context: Context, manager: AppWidgetManager, widgetId: Int, payload: UsagePayload?, now: Long) {
    val views =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        // The launcher picks the largest layout that fits as the widget is resized, without waking the app.
        RemoteViews(
          WidgetSize.ALL.associate { size ->
            SizeF(size.minWidthDp.toFloat(), size.minHeightDp.toFloat()) to build(context, widgetId, payload, size, now)
          }
        )
      } else {
        // Before API 31 the provider redraws on resize: portrait is min width x max height, landscape the reverse.
        val options = manager.getAppWidgetOptions(widgetId)
        RemoteViews(
          build(context, widgetId, payload, sizeFor(options, AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT), now),
          build(context, widgetId, payload, sizeFor(options, AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT), now)
        )
      }
    manager.updateAppWidget(widgetId, views)
  }

  private fun sizeFor(options: Bundle, widthKey: String, heightKey: String): WidgetSize {
    val width = options.getInt(widthKey)
    // Unknown before the launcher reports a size: the widget's default 4x2.
    return if (width == 0) WidgetSize.forDp(SECOND_LIMIT_MIN_WIDTH_DP, 180) else WidgetSize.forDp(width, options.getInt(heightKey))
  }

  private fun build(context: Context, widgetId: Int, payload: UsagePayload?, size: WidgetSize, now: Long): RemoteViews {
    val model =
      payload?.let {
        buildWidgetModel(
          it,
          UsageWidgetStore.desktop(context, widgetId),
          UsageWidgetStore.windowChoice(context, widgetId),
          size,
          now
        )
      }
    val views =
      if (payload == null || model == null) emptyViews(context, payload) else usageViews(context, payload, model, size)
    views.setOnClickPendingIntent(android.R.id.background, openUsage(context, widgetId, model?.hostId))
    return views
  }

  private fun emptyViews(context: Context, payload: UsagePayload?): RemoteViews =
    RemoteViews(context.packageName, R.layout.orca_usage_widget_empty).apply {
      setTextViewText(R.id.orca_usage_widget_empty_title, payload?.labels?.emptyTitle ?: context.getString(R.string.orca_usage_widget_label))
      setTextViewText(
        R.id.orca_usage_widget_empty_body,
        payload?.labels?.empty ?: context.getString(R.string.orca_usage_widget_open_app)
      )
    }

  private fun usageViews(context: Context, payload: UsagePayload, model: WidgetModel, size: WidgetSize): RemoteViews {
    val layout = if (size.stacked) R.layout.orca_usage_widget_small else R.layout.orca_usage_widget_medium
    val views = RemoteViews(context.packageName, layout)
    views.setTextViewText(R.id.orca_usage_widget_host, model.hostName)
    views.setTextViewText(R.id.orca_usage_widget_offline, payload.labels.offline)
    views.setViewVisibility(R.id.orca_usage_widget_offline, if (model.online) View.GONE else View.VISIBLE)
    views.setTextViewText(R.id.orca_usage_widget_updated, model.updated)
    // Stale rows go in the container that is translucent in XML: RemoteViews can't set a view's alpha.
    val rows = if (model.stale) R.id.orca_usage_widget_rows_dim else R.id.orca_usage_widget_rows
    views.setViewVisibility(R.id.orca_usage_widget_rows, if (model.stale) View.GONE else View.VISIBLE)
    views.setViewVisibility(R.id.orca_usage_widget_rows_dim, if (model.stale) View.VISIBLE else View.GONE)
    // A launcher re-applies an update onto the views it already shows, where addView would append.
    views.removeAllViews(R.id.orca_usage_widget_rows)
    views.removeAllViews(R.id.orca_usage_widget_rows_dim)
    val split = size.splits(model.providers.size)
    for (provider in model.providers) {
      for (meter in if (split) provider.meters else provider.meters.take(1)) {
        views.addView(rows, rowViews(context, provider, meter, provider.meters.getOrNull(1).takeUnless { split }, size))
      }
    }
    return views
  }

  /** One limit of one agent: its bar, and the agent's other limit as quiet text where the caption has room. */
  private fun rowViews(context: Context, provider: ProviderModel, meter: MeterModel, second: MeterModel?, size: WidgetSize): RemoteViews {
    val layout = if (size.stacked) R.layout.orca_usage_widget_row_stacked else R.layout.orca_usage_widget_row
    return RemoteViews(context.packageName, layout).apply {
      setTextViewText(R.id.orca_usage_widget_title, provider.title)
      val icon = PROVIDER_ICONS[provider.id]
      if (icon != null) {
        setImageViewResource(R.id.orca_usage_widget_icon, icon)
        setViewVisibility(R.id.orca_usage_widget_letter, View.GONE)
      } else {
        setViewVisibility(R.id.orca_usage_widget_icon, View.GONE)
        setTextViewText(R.id.orca_usage_widget_letter, provider.title.take(1).uppercase())
      }
      setTextViewText(R.id.orca_usage_widget_value, meter.value)
      setImageViewResource(R.id.orca_usage_widget_fill, TONE_FILLS.getValue(meter.tone))
      setInt(R.id.orca_usage_widget_fill, "setImageLevel", meter.level)
      setTextViewText(R.id.orca_usage_widget_caption, listOfNotNull(meter.label.ifEmpty { null }, meter.resets).joinToString(" · "))
      if (second != null) {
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
