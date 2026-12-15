package expo.modules.orcawatchconnectivity

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.google.android.gms.wearable.CapabilityClient
import com.google.android.gms.wearable.PutDataMapRequest
import com.google.android.gms.wearable.Wearable
import dev.orca.watchwire.PushKind
import dev.orca.watchwire.SnapshotGate
import dev.orca.watchwire.WatchAvailability
import dev.orca.watchwire.WatchPayload
import dev.orca.watchwire.WatchWire
import java.util.UUID

// Owns the Data Layer link from process start, like the iOS WatchSessionBridge. JS registers later;
// until then, and if a reply misses its deadline, the watch gets phone_unavailable and retries the same id.
object WatchLink {
  private class Pending(val context: Context, val nodeId: String, val commandId: String)

  private val lock = Any()
  private val main = Handler(Looper.getMainLooper())
  private val pending = HashMap<String, Pending>()
  private val gate = SnapshotGate()
  private var emitter: ((Map<String, Any?>) -> Unit)? = null
  private var registeredAt = 0L

  fun attach(emit: (Map<String, Any?>) -> Unit) = synchronized(lock) {
    if (emitter == null) registeredAt = System.currentTimeMillis()
    emitter = emit
  }

  fun detach() = synchronized(lock) { emitter = null }

  @Volatile private var watchPresent = false
  private var capabilityListener: CapabilityClient.OnCapabilityChangedListener? = null

  fun watchAvailable(): Boolean = watchPresent

  /** Follows whether a paired watch has the Orca app, so JS opens host clients only when one does. */
  fun trackWatch(context: Context, onChange: (Boolean) -> Unit) {
    val client = Wearable.getCapabilityClient(context)
    fun update(ids: Collection<String>) {
      val present = WatchAvailability.present(ids)
      if (present != watchPresent) {
        watchPresent = present
        onChange(present)
      }
    }
    val listener = CapabilityClient.OnCapabilityChangedListener { info ->
      update(info.nodes.map { it.id })
    }
    synchronized(lock) {
      capabilityListener?.let { client.removeListener(it) }
      capabilityListener = listener
    }
    client.addListener(listener, WatchWire.WATCH_CAPABILITY)
    client.getCapability(WatchWire.WATCH_CAPABILITY, CapabilityClient.FILTER_ALL)
      .addOnSuccessListener { info -> update(info.nodes.map { it.id }) }
    // No Wear API on this phone: no watch. The default stays false.
  }

  fun stopTrackingWatch(context: Context) {
    val listener = synchronized(lock) { capabilityListener.also { capabilityListener = null } } ?: return
    Wearable.getCapabilityClient(context).removeListener(listener)
    watchPresent = false
  }

  fun pushSnapshot(context: Context, snapshot: Map<String, Any?>) {
    val json = WatchPayload.toJson(snapshot)
    val kind = synchronized(lock) { gate.decide(json, System.currentTimeMillis()) }
    if (kind == PushKind.SKIP) return
    val request = PutDataMapRequest.create(WatchWire.SNAPSHOT_PATH)
      .apply { dataMap.putString(WatchWire.SNAPSHOT_KEY, json) }
      .asPutDataRequest()
    if (kind == PushKind.URGENT) request.setUrgent()
    // No Wear API on the phone, or no watch: the next push retries.
    Wearable.getDataClient(context).putDataItem(request)
      .addOnFailureListener { synchronized(lock) { gate.reset() } }
  }

  fun onCommand(context: Context, nodeId: String, raw: ByteArray) {
    val command = WatchPayload.parseObject(String(raw, Charsets.UTF_8))
    val commandId = (command?.get("id") as? String).orEmpty()
    val token = UUID.randomUUID().toString()
    val forward = synchronized(lock) {
      val emit = emitter
      if (emit == null || command == null) {
        null
      } else {
        pending[token] = Pending(context, nodeId, commandId)
        Pair(emit, registeredAt)
      }
    }
    if (forward == null) {
      val reason = if (command == null) "invalid" else "phone_unavailable"
      reply(context, nodeId, WatchPayload.failure(commandId, reason))
      return
    }
    val (emit, jsRegisteredAt) = forward
    emit(
      mapOf(
        "replyToken" to token,
        "command" to command,
        "receivedAt" to System.currentTimeMillis(),
        "jsRegisteredAt" to jsRegisteredAt
      )
    )
    main.postDelayed(
      { finish(token, WatchPayload.failure(commandId, "phone_unavailable")) },
      WatchWire.REPLY_DEADLINE_MS
    )
  }

  fun sendReply(token: String, reply: Map<String, Any?>) = finish(token, WatchPayload.toJson(reply))

  private fun finish(token: String, body: String) {
    val entry = synchronized(lock) { pending.remove(token) } ?: return
    reply(entry.context, entry.nodeId, body)
  }

  private fun reply(context: Context, nodeId: String, body: String) {
    Wearable.getMessageClient(context).sendMessage(nodeId, WatchWire.REPLY_PATH, body.toByteArray())
  }
}
