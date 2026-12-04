package expo.modules.orcausagewidget

import android.content.Context
import android.content.SharedPreferences

// Excluded from device transfer (plugins/android-device-transfer-rules.js): it belongs to this phone's pairings.
private const val PREFS = "orca_usage_widget"
private const val PAYLOAD = "payload"

/** The app's last payload and each placed widget's settings. */
internal object UsageWidgetStore {
  private fun prefs(context: Context): SharedPreferences = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun payload(context: Context): UsagePayload? = parseUsagePayload(prefs(context).getString(PAYLOAD, null))

  fun writePayload(context: Context, json: String?) {
    prefs(context).edit().apply { if (json == null) remove(PAYLOAD) else putString(PAYLOAD, json) }.apply()
  }

  /** A desktop id, or null for the most recently updated one. */
  fun desktop(context: Context, widgetId: Int): String? = prefs(context).getString("desktop:$widgetId", null)

  fun windowChoice(context: Context, widgetId: Int): WindowChoice = WindowChoice.from(prefs(context).getString("window:$widgetId", null))

  fun writeSettings(context: Context, widgetId: Int, desktop: String?, choice: WindowChoice) {
    prefs(context).edit().putString("desktop:$widgetId", desktop).putString("window:$widgetId", choice.stored).apply()
  }

  fun forget(context: Context, widgetIds: IntArray) {
    prefs(context).edit().apply { widgetIds.forEach { remove("desktop:$it").remove("window:$it") } }.apply()
  }
}
