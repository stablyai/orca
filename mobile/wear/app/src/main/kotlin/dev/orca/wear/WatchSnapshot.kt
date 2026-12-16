package dev.orca.wear

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * Mirrors mobile/src/watch/watch-contract.ts, v1. Fields the watch does not show are left out, so they
 * (prompt detail, tool names, option labels) are never written to its cache.
 */
@Serializable
enum class SessionStatus {
    @SerialName("needs-input") NEEDS_INPUT,
    @SerialName("working") WORKING,
    @SerialName("done") DONE,
    @SerialName("idle") IDLE,
}

@Serializable
enum class HostConnection {
    @SerialName("connected") CONNECTED,
    @SerialName("connecting") CONNECTING,
    @SerialName("offline") OFFLINE,
}

@Serializable
data class WatchHost(
    val hostId: String,
    val name: String,
    val connection: HostConnection = HostConnection.OFFLINE,
)

@Serializable
data class WatchSession(
    val key: String,
    val hostId: String,
    val title: String,
    val agent: String,
    val workspace: String,
    val status: SessionStatus = SessionStatus.IDLE,
    val latest: String? = null,
    val updatedAt: Long,
    val pendingPromptId: String? = null,
)

@Serializable
data class WatchPrompt(
    val promptId: String,
    val sessionKey: String,
    val title: String,
)

@Serializable
data class WatchSnapshot(
    val v: Int,
    val generatedAt: Long,
    val hosts: List<WatchHost> = emptyList(),
    val sessions: List<WatchSession> = emptyList(),
    val prompts: List<WatchPrompt> = emptyList(),
)

const val SNAPSHOT_VERSION = 1

object SnapshotCodec {
    private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }

    fun encode(snapshot: WatchSnapshot): String = json.encodeToString(snapshot)

    /** Null for malformed JSON and for a version this build does not know. */
    fun decode(text: String?): WatchSnapshot? =
        text?.let { runCatching { json.decodeFromString<WatchSnapshot>(it) }.getOrNull() }
            ?.takeIf { it.v == SNAPSHOT_VERSION }

    /** The phone answers a refresh with `{ok: true, snapshot}`; failures and other replies carry none. */
    fun decodeReply(text: String): WatchSnapshot? = runCatching {
        val root = json.parseToJsonElement(text).jsonObject
        if (root["ok"]?.jsonPrimitive?.boolean != true) return@runCatching null
        root["snapshot"]?.let { json.decodeFromJsonElement<WatchSnapshot>(it) }
    }.getOrNull()?.takeIf { it.v == SNAPSHOT_VERSION }
}

/** A refresh reply can race a Data Item, so an older reply never replaces a newer snapshot. */
fun WatchSnapshot.supersedes(current: WatchSnapshot?): Boolean =
    current == null || generatedAt >= current.generatedAt

/**
 * Data Items are last-writer-wins on the Data Layer, so the newest one is the phone's latest word even
 * when its clock stepped back; ordering by generatedAt would pin the watch to the pre-step snapshot.
 * Only a refresh reply, which has no such ordering from the Data Layer, is checked against the cache.
 */
fun WatchSnapshot.replaces(current: WatchSnapshot?, fromRefreshReply: Boolean): Boolean =
    !fromRefreshReply || supersedes(current)
