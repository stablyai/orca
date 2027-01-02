package expo.modules.orcausagewidget

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.CheckBox
import android.widget.ImageView
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.TextView

/** Edit widget: the desktop, the agents and their order, the limits, the layout and reset times. Placing a widget skips it. */
class OrcaUsageWidgetConfigActivity : Activity() {
  // What Done saves; kept across a rotation or a light/dark switch, which recreate the screen.
  private var draft = WidgetSettings()
  // Whether the agent list was set here or saved as chosen: an emptied list then stays empty.
  private var agentsSet = false
  private var labels = UsageLabels(null)
  /** Id and name of every agent the app last reported, then of chosen agents it no longer reports. */
  private var offered = emptyList<Pair<String, String>>()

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
    labels = payload?.labels ?: UsageLabels(null)
    draft = savedInstanceState?.let { state -> WidgetSettings.from { state.getString(it) } } ?: UsageWidgetStore.settings(this, widgetId)
    agentsSet = savedInstanceState?.getBoolean(AGENTS_SET) ?: draft.chooseAgents
    val reported = payload?.hosts.orEmpty().flatMap { it.providers }.distinctBy { it.id }.map { it.id to it.title }
    offered = reported + draft.agents.filter { id -> reported.none { it.first == id } }.map { it to it }

    val desktops = listOf<Pair<String?, String>>(null to labels.automaticDesktop) + payload?.hosts.orEmpty().map { it.id to it.name }
    options(R.id.orca_usage_widget_config_desktops, R.id.orca_usage_widget_config_desktops_title, labels.showUsageFor, desktops, draft.desktop) {
      draft = draft.copy(desktop = it)
    }
    val agentModes = listOf(false to labels.agentsAutomatic, true to labels.agentsChoose)
    options(R.id.orca_usage_widget_config_agent_mode, R.id.orca_usage_widget_config_agent_mode_title, labels.agents, agentModes, draft.chooseAgents) { choose ->
      // Choosing for the first time starts from every agent, so Done doesn't save an empty widget by accident.
      val agents = if (choose && !agentsSet && draft.agents.isEmpty()) offered.map { it.first } else draft.agents
      agentsSet = agentsSet || choose
      draft = draft.copy(chooseAgents = choose, agents = agents)
      showAgents()
    }
    val windows = listOf(
      WindowChoice.BOTH to labels.windowBoth,
      WindowChoice.HIGHEST to labels.limitAutomatic,
      WindowChoice.SESSION to labels.session,
      WindowChoice.WEEKLY to labels.weekly
    )
    options(R.id.orca_usage_widget_config_windows, R.id.orca_usage_widget_config_windows_title, labels.usageWindow, windows, draft.window) {
      draft = draft.copy(window = it)
    }
    val layouts = listOf(LayoutChoice.STANDARD to labels.layoutStandard, LayoutChoice.SINGLE_BAR to labels.layoutSingleBar)
    options(R.id.orca_usage_widget_config_layouts, R.id.orca_usage_widget_config_layouts_title, labels.layout, layouts, draft.layout) {
      draft = draft.copy(layout = it)
    }
    val resets = listOf(ResetChoice.AUTO to labels.resetAuto, ResetChoice.SHOW to labels.resetShow, ResetChoice.HIDE to labels.resetHide)
    options(R.id.orca_usage_widget_config_resets, R.id.orca_usage_widget_config_resets_title, labels.resetTime, resets, draft.reset) {
      draft = draft.copy(reset = it)
    }
    showAgents()

    findViewById<View>(R.id.orca_usage_widget_config_done).apply {
      contentDescription = labels.done
      setOnClickListener {
        // A widget removed while this was open has had its settings cleared; saving would bring them back for good.
        if (widgetId in OrcaUsageWidgetProvider.widgetIds(this@OrcaUsageWidgetConfigActivity)) {
          UsageWidgetStore.writeSettings(this@OrcaUsageWidgetConfigActivity, widgetId, draft)
          OrcaUsageWidgetProvider.renderAll(applicationContext)
          setResult(RESULT_OK, result)
        }
        finish()
      }
    }
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    draft.stored().forEach { (key, value) -> outState.putString(key, value) }
    outState.putBoolean(AGENTS_SET, agentsSet)
  }

  /** Titles and fills a radio group; a value no longer offered picks the first. */
  private fun <T> options(groupId: Int, titleId: Int, title: String, options: List<Pair<T, String>>, current: T, onPick: (T) -> Unit) {
    findViewById<TextView>(titleId).text = title
    val group = findViewById<RadioGroup>(groupId)
    // Ripples stop at the group's round corners.
    group.clipToOutline = true
    // The draft restores each pick. Android's own restore goes by option position, which names another desktop
    // once the list has changed.
    group.isSaveFromParentEnabled = false
    // Ids below the 0x7f… range aapt gives resources.
    val firstId = (GROUP_IDS.indexOf(groupId) + 1) shl 16
    options.forEachIndexed { index, (_, label) ->
      (layoutInflater.inflate(R.layout.orca_usage_widget_config_option, group, false) as RadioButton).apply {
        id = firstId + index
        text = label
        group.addView(this)
      }
    }
    val shown = options.indexOfFirst { it.first == current }.coerceAtLeast(0)
    group.check(firstId + shown)
    // Done saves what the group shows, also where the saved value is no longer offered.
    onPick(options[shown].first)
    group.setOnCheckedChangeListener { _, checkedId -> options.getOrNull(checkedId - firstId)?.let { onPick(it.first) } }
  }

  /** Chosen agents first, in the order the widget shows them, then the rest. [focus] keeps TalkBack on the control just used. */
  private fun showAgents(focus: Pair<String, Int>? = null) {
    val list = findViewById<ViewGroup>(R.id.orca_usage_widget_config_agents)
    list.clipToOutline = true
    list.visibility = if (draft.chooseAgents) View.VISIBLE else View.GONE
    list.removeAllViews()
    if (!draft.chooseAgents) {
      return
    }
    val chosen = draft.agents
    val rows = chosen.mapNotNull { id -> offered.firstOrNull { it.first == id } } + offered.filter { it.first !in chosen }
    for ((id, name) in rows) {
      val position = chosen.indexOf(id)
      val row = layoutInflater.inflate(R.layout.orca_usage_widget_config_agent, list, false)
      row.tag = id
      row.findViewById<TextView>(R.id.orca_usage_widget_title).text = name
      val icon = providerIcon(id)
      row.findViewById<ImageView>(R.id.orca_usage_widget_icon).apply { if (icon != null) setImageResource(icon) else visibility = View.GONE }
      row.findViewById<TextView>(R.id.orca_usage_widget_letter).apply { if (icon == null) text = name.take(1).uppercase() else visibility = View.GONE }
      // Its stroke is clear until the agent is chosen, so every row keeps one width.
      row.findViewById<View>(R.id.orca_usage_widget_config_agent_check).isActivated = position >= 0
      row.contentDescription = name
      // TalkBack reads the row as a checkbox: its name, then checked or not.
      row.accessibilityDelegate =
        object : View.AccessibilityDelegate() {
          override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
            super.onInitializeAccessibilityNodeInfo(host, info)
            info.className = CheckBox::class.java.name
            info.isCheckable = true
            // The replacement, setChecked(Int), needs API 36.
            @Suppress("DEPRECATION")
            info.isChecked = position >= 0
          }
        }
      row.setOnClickListener {
        draft = draft.copy(agents = if (position >= 0) chosen - id else chosen + id)
        showAgents(id to View.NO_ID)
      }
      arrow(row, R.id.orca_usage_widget_config_agent_up, labels.moveUp, id, name, position, -1)
      arrow(row, R.id.orca_usage_widget_config_agent_down, labels.moveDown, id, name, position, 1)
      list.addView(row)
    }
    if (focus != null) {
      // After layout: a view just added can't take accessibility focus yet.
      list.post {
        val row = list.findViewWithTag<View>(focus.first) ?: return@post
        val target = row.findViewById<View>(focus.second)?.takeIf { it.isEnabled && it.visibility == View.VISIBLE } ?: row
        target.performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null)
      }
    }
  }

  /** Moves a chosen agent one place; hidden for an unchosen agent, off at the end of the list. */
  private fun arrow(row: View, buttonId: Int, label: String, id: String, name: String, position: Int, by: Int) {
    val chosen = draft.agents
    row.findViewById<View>(buttonId).apply {
      contentDescription = label.fill(name)
      visibility = if (position >= 0) View.VISIBLE else View.GONE
      isEnabled = position >= 0 && position + by in chosen.indices
      alpha = if (isEnabled) 1f else DISABLED_ALPHA
      setOnClickListener {
        draft = draft.copy(agents = chosen.toMutableList().apply { add(position + by, removeAt(position)) })
        showAgents(id to buttonId)
      }
    }
  }

  private companion object {
    // Each group's place here numbers its options' ids.
    val GROUP_IDS = listOf(
      R.id.orca_usage_widget_config_desktops,
      R.id.orca_usage_widget_config_agent_mode,
      R.id.orca_usage_widget_config_windows,
      R.id.orca_usage_widget_config_layouts,
      R.id.orca_usage_widget_config_resets
    )
    const val AGENTS_SET = "agentsSet"
    // MODAL_MAX_WIDTH, and orca_usage_widget_sheet's gap on each side.
    const val MAX_WIDTH_DP = 480 + 2 * 8
    const val DISABLED_ALPHA = 0.3f
  }
}
