package expo.modules.orcawatchconnectivity

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class OrcaWatchConnectivityModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("OrcaWatchConnectivity")

    Events("onCommand", "onWatchAvailability")

    Function("start") {
      WatchLink.attach { payload -> sendEvent("onCommand", payload) }
    }

    Function("sendReply") { replyToken: String, reply: Map<String, Any?> ->
      WatchLink.sendReply(replyToken, reply)
    }

    Function("updateContext") { context: Map<String, Any?> ->
      appContext.reactContext?.applicationContext?.let { WatchLink.pushSnapshot(it, context) }
    }

    Function("watchAvailable") { WatchLink.watchAvailable() }

    OnCreate {
      appContext.reactContext?.applicationContext?.let { context ->
        WatchLink.trackWatch(context) { present ->
          sendEvent("onWatchAvailability", mapOf("available" to present))
        }
      }
    }

    OnDestroy {
      appContext.reactContext?.applicationContext?.let { WatchLink.stopTrackingWatch(it) }
      WatchLink.detach()
    }
  }
}
