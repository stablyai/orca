package expo.modules.orcausagewidget

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.TextView

/** Edit widget: which desktop it shows and which limit leads each agent. Placing a widget skips it. */
class OrcaUsageWidgetConfigActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val widgetId = intent?.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
      ?: AppWidgetManager.INVALID_APPWIDGET_ID
    val result = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId)
    setResult(RESULT_CANCELED, result)
    // Exported for the launcher, so only this app's own widgets are configurable here.
    if (widgetId !in OrcaUsageWidgetProvider.widgetIds(this)) {
      finish()
      return
    }
    setContentView(R.layout.orca_usage_widget_config)
    // The dialog theme dims the home screen and closes on a tap outside; this docks its card at the foot.
    val maxWidth = (MAX_WIDTH_DP * resources.displayMetrics.density).toInt()
    window.setLayout(minOf(resources.displayMetrics.widthPixels, maxWidth), WRAP_CONTENT)
    window.setGravity(Gravity.BOTTOM)
    val payload = UsageWidgetStore.payload(this)
    val labels = payload?.labels ?: UsageLabels(null)

    findViewById<TextView>(R.id.orca_usage_widget_config_desktop_title).text = labels.showUsageFor
    val desktops = listOf<Pair<String?, String>>(null to labels.automaticDesktop) +
      payload?.hosts.orEmpty().map { it.id to it.name }
    val pickDesktop = options(R.id.orca_usage_widget_config_desktops, desktops, UsageWidgetStore.desktop(this, widgetId))

    findViewById<TextView>(R.id.orca_usage_widget_config_limit_title).text = labels.limit
    val choices = listOf(
      WindowChoice.AUTOMATIC to labels.limitAutomatic,
      WindowChoice.SESSION to labels.session,
      WindowChoice.WEEKLY to labels.weekly
    )
    val pickChoice = options(R.id.orca_usage_widget_config_limits, choices, UsageWidgetStore.windowChoice(this, widgetId))

    findViewById<Button>(R.id.orca_usage_widget_config_done).apply {
      text = labels.done
      setOnClickListener {
        UsageWidgetStore.writeSettings(this@OrcaUsageWidgetConfigActivity, widgetId, pickDesktop(), pickChoice())
        OrcaUsageWidgetProvider.renderAll(applicationContext)
        setResult(RESULT_OK, result)
        finish()
      }
    }
  }

  /** Fills a radio group and returns a reader for the picked value; a value no longer offered picks the first. */
  private fun <T> options(groupId: Int, options: List<Pair<T, String>>, current: T): () -> T {
    val group = findViewById<RadioGroup>(groupId)
    // Ids stable across recreation, so a rotation restores the pick not yet saved.
    val firstId = if (groupId == R.id.orca_usage_widget_config_desktops) DESKTOP_IDS else LIMIT_IDS
    // Ripples stop at the group's round corners.
    group.clipToOutline = true
    val buttons = options.mapIndexed { index, (_, label) ->
      (layoutInflater.inflate(R.layout.orca_usage_widget_config_option, group, false) as RadioButton).apply {
        id = firstId + index
        text = label
        group.addView(this)
      }
    }
    group.check(buttons[options.indexOfFirst { it.first == current }.coerceAtLeast(0)].id)
    return { options[buttons.indexOfFirst { it.id == group.checkedRadioButtonId }.coerceAtLeast(0)].first }
  }

  private companion object {
    // Below the 0x7f… range aapt gives resource ids.
    const val DESKTOP_IDS = 0x00100000
    const val LIMIT_IDS = 0x00200000
    const val MAX_WIDTH_DP = 480
  }
}
