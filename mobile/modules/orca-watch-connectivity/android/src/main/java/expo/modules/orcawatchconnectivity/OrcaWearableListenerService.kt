package expo.modules.orcawatchconnectivity

import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.WearableListenerService
import dev.orca.watchwire.WatchWire

class OrcaWearableListenerService : WearableListenerService() {
  override fun onMessageReceived(event: MessageEvent) {
    if (event.path == WatchWire.COMMAND_PATH) {
      WatchLink.onCommand(applicationContext, event.sourceNodeId, event.data)
    }
  }
}
