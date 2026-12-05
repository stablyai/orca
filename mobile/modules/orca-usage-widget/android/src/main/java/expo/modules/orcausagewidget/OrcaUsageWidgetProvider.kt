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
open class OrcaUsageWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, widgetIds: IntArray) {
    renderAll(context)
  }

  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, widgetId: Int, options: Bundle) {
    renderAll(context)
  }

  override fun onDeleted(context: Context, widgetIds: IntArray) {
    UsageWidgetStore.forget(context, widgetIds)
  }

  // The last widget of one picker entry is gone; the other entry's widgets keep their refresh.
  override fun onDisabled(context: Context) {
    renderAll(context)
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

    // Both picker entries: every lookup goes through here, so neither can be left out.
    private val PROVIDERS = listOf(OrcaUsageWidgetProvider::class.java, OrcaUsageSmallWidgetProvider::class.java)

    internal fun widgetIds(context: Context): IntArray {
      val manager = AppWidgetManager.getInstance(context) ?: return IntArray(0)
      return PROVIDERS.flatMap { manager.getAppWidgetIds(ComponentName(context, it)).asList() }.toIntArray()
    }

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

/** The picker's 2x2 entry: the same widget at another starting size, so nothing here differs. */
class OrcaUsageSmallWidgetProvider : OrcaUsageWidgetProvider()
