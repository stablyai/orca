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

  fun settings(context: Context, widgetId: Int): WidgetSettings {
    val prefs = prefs(context)
    return WidgetSettings.from { prefs.getString("$it:$widgetId", null) }
  }

  fun writeSettings(context: Context, widgetId: Int, settings: WidgetSettings) {
    prefs(context).edit().apply { settings.stored().forEach { (key, value) -> putString("$key:$widgetId", value) } }.apply()
  }

  fun forget(context: Context, widgetIds: IntArray) {
    prefs(context).edit().apply { widgetIds.forEach { id -> WidgetSettings.KEYS.forEach { remove("$it:$id") } } }.apply()
  }
}
