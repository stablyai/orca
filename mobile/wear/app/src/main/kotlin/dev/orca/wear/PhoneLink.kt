package dev.orca.wear

import android.content.Context
import com.google.android.gms.wearable.CapabilityClient
import com.google.android.gms.wearable.Node
import com.google.android.gms.wearable.Wearable
import dev.orca.watchwire.WatchWire
import java.util.UUID
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.tasks.await
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

object PhoneLink {
    /** Whether a phone running Orca is reachable, now and as it changes. */
    fun reachable(context: Context): Flow<Boolean> = callbackFlow {
        val client = Wearable.getCapabilityClient(context.applicationContext)
        val listener = CapabilityClient.OnCapabilityChangedListener { trySend(it.nodes.isNotEmpty()) }
        client.addListener(listener, WatchWire.PHONE_CAPABILITY)
        trySend(phoneNode(context) != null)
        awaitClose { client.removeListener(listener) }
    }

    /** `refresh` asks for a fresh snapshot, which comes back as the reply. */
    suspend fun refresh(context: Context): Boolean = send(context, WatchCommands.refresh(UUID.randomUUID().toString()))

    suspend fun openOnPhone(context: Context, sessionKey: String): Boolean =
        send(context, WatchCommands.openOnPhone(UUID.randomUUID().toString(), sessionKey))

    private suspend fun send(context: Context, command: String): Boolean {
        val node = phoneNode(context) ?: return false
        return runCatching {
            Wearable.getMessageClient(context.applicationContext)
                .sendMessage(node.id, WatchWire.COMMAND_PATH, command.toByteArray())
                .await()
        }.isSuccess
    }

    private suspend fun phoneNode(context: Context): Node? = runCatching {
        Wearable.getCapabilityClient(context.applicationContext)
            .getCapability(WatchWire.PHONE_CAPABILITY, CapabilityClient.FILTER_REACHABLE)
            .await()
            .nodes
            .let { nodes -> nodes.firstOrNull { it.isNearby } ?: nodes.firstOrNull() }
    }.getOrNull()
}

/** Commands the watch may send. Both are read-only on the phone: a snapshot refresh and a screen change. */
object WatchCommands {
    fun refresh(id: String): String = buildJsonObject {
        put("v", SNAPSHOT_VERSION)
        put("id", id)
        put("type", "refresh")
    }.toString()

    fun openOnPhone(id: String, sessionKey: String): String = buildJsonObject {
        put("v", SNAPSHOT_VERSION)
        put("id", id)
        put("type", "openOnPhone")
        put("sessionKey", sessionKey)
    }.toString()
}
