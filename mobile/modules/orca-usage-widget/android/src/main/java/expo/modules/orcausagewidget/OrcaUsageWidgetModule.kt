package expo.modules.orcausagewidget

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class OrcaUsageWidgetModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("OrcaUsageWidget")

    Function("updateSummary") { json: String -> store(json) }

    Function("clearSummary") { store(null) }

    Function("hasPlacedWidgets") {
      appContext.reactContext?.let { OrcaUsageWidgetProvider.widgetIds(it).isNotEmpty() } ?: false
    }
  }

  private fun store(json: String?) {
    val context = appContext.reactContext?.applicationContext ?: return
    UsageWidgetStore.writePayload(context, json)
    OrcaUsageWidgetProvider.renderAll(context)
  }
}
