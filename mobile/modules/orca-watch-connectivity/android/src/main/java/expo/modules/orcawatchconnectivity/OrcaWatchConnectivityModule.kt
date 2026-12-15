package expo.modules.orcawatchconnectivity

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class OrcaWatchConnectivityModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("OrcaWatchConnectivity")

    Events("onCommand")

    Function("start") {
      WatchLink.attach { payload -> sendEvent("onCommand", payload) }
    }

    Function("sendReply") { replyToken: String, reply: Map<String, Any?> ->
      WatchLink.sendReply(replyToken, reply)
    }

    Function("updateContext") { context: Map<String, Any?> ->
      appContext.reactContext?.applicationContext?.let { WatchLink.pushSnapshot(it, context) }
    }

    OnDestroy { WatchLink.detach() }
  }
}
