package dev.orca.watchwire

import org.json.JSONArray
import org.json.JSONObject

/**
 * Decides which snapshots reach the Data Layer: a changed one at once, an unchanged one as a heartbeat.
 * Both go out urgent. Without setUrgent the system may hold a Data Item for up to 30 minutes, longer
 * than the watch's 10 minute stale threshold, so a lazy heartbeat would mark a healthy phone stale.
 */
class SnapshotGate {
    private var lastKey: String? = null
    private var lastAt = 0L

    fun shouldPush(json: String, now: Long): Boolean {
        val key = WatchPayload.contentKey(json)
        if (key == lastKey && now - lastAt < WatchWire.HEARTBEAT_MS) return false
        lastKey = key
        lastAt = now
        return true
    }

    fun reset() {
        lastKey = null
    }
}

object WatchPayload {
    fun toJson(value: Map<String, Any?>): String = JSONObject(normalize(value) as Map<*, *>).toString()

    fun parseObject(text: String): Map<String, Any?>? =
        runCatching { unwrapObject(JSONObject(text)) }.getOrNull()

    fun failure(id: String, reason: String): String =
        toJson(mapOf("v" to 1, "id" to id.ifEmpty { "invalid" }, "ok" to false, "reason" to reason))

    /**
     * What the watch renders, in order: host connections, then per session its row text and status, then
     * prompt titles. Volatile stamps (generatedAt, updatedAt, createdAt, feed times) and fields the watch
     * never shows stay out, so a streaming agent does not push a Data Item per update. Add a field here
     * when the Wear app starts rendering it; until then the next heartbeat carries it.
     */
    fun contentKey(json: String): String = runCatching {
        val root = JSONObject(json)
        val key = JSONArray()
        root.optJSONArray("hosts").forEachObject { key.put(it.opt("connection")) }
        root.optJSONArray("sessions").forEachObject { s ->
            key.put(JSONArray(listOf("key", "title", "agent", "workspace", "status", "latest", "pendingPromptId").map(s::opt)))
        }
        root.optJSONArray("prompts").forEachObject { key.put(JSONArray(listOf(it.opt("promptId"), it.opt("title")))) }
        key.toString()
    }.getOrDefault(json)

    private fun JSONArray?.forEachObject(block: (JSONObject) -> Unit) {
        if (this == null) return
        for (i in 0 until length()) optJSONObject(i)?.let(block)
    }

    // The bridge hands JS numbers over as Double, and org.json would print 1.7E12 for them.
    private fun normalize(value: Any?): Any? = when (value) {
        is Map<*, *> -> value.entries.associate { (k, v) -> k.toString() to normalize(v) }
        is Iterable<*> -> value.map(::normalize)
        is Double -> if (value.isFinite() && value == Math.rint(value)) value.toLong() else value
        else -> value
    }

    private fun unwrapObject(value: JSONObject): Map<String, Any?> =
        value.keys().asSequence().associateWith { unwrap(value.get(it)) }

    private fun unwrap(value: Any?): Any? = when (value) {
        is JSONObject -> unwrapObject(value)
        is JSONArray -> (0 until value.length()).map { unwrap(value.get(it)) }
        JSONObject.NULL -> null
        else -> value
    }
}
