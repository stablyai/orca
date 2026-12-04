package expo.modules.orcausagewidget

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle

/** Redraws usage widgets from the app's last payload; it never talks to a desktop itself. */
class OrcaUsageWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, widgetIds: IntArray) {
    renderAll(context)
  }

  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, widgetId: Int, options: Bundle) {
    renderAll(context)
  }

  override fun onDeleted(context: Context, widgetIds: IntArray) {
    UsageWidgetStore.forget(context, widgetIds)
  }

  override fun onDisabled(context: Context) {
    scheduleRefresh(context, null)
  }

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == ACTION_REFRESH) {
      renderAll(context)
    } else {
      super.onReceive(context, intent)
    }
  }

  companion object {
    private const val ACTION_REFRESH = "expo.modules.orcausagewidget.REFRESH"

    internal fun widgetIds(context: Context): IntArray =
      AppWidgetManager.getInstance(context)?.getAppWidgetIds(ComponentName(context, OrcaUsageWidgetProvider::class.java))
        ?: IntArray(0)

    internal fun renderAll(context: Context) {
      val manager = AppWidgetManager.getInstance(context) ?: return
      val widgetIds = widgetIds(context)
      val payload = UsageWidgetStore.payload(context)
      val now = System.currentTimeMillis()
      for (widgetId in widgetIds) {
        UsageWidgetRenderer.render(context, manager, widgetId, payload, now)
      }
      scheduleRefresh(context, if (widgetIds.isEmpty()) null else payload?.let { nextRefreshAt(it, now) })
    }

    // Inexact and non-waking, so it needs no exact-alarm permission and never wakes a sleeping phone.
    private fun scheduleRefresh(context: Context, at: Long?) {
      val alarms = context.getSystemService(AlarmManager::class.java) ?: return
      val refresh =
        PendingIntent.getBroadcast(
          context,
          0,
          Intent(context, OrcaUsageWidgetProvider::class.java).setAction(ACTION_REFRESH),
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
      if (at == null) alarms.cancel(refresh) else alarms.set(AlarmManager.RTC, at, refresh)
    }
  }
}
