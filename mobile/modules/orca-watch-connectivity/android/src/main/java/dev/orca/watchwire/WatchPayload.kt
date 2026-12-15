package dev.orca.watchwire

import org.json.JSONArray
import org.json.JSONObject

enum class PushKind { SKIP, ROUTINE, URGENT }

/** Decides which snapshots reach the Data Layer: a changed one at once, an unchanged one as a heartbeat. */
class SnapshotGate {
    private var lastKey: String? = null
    private var lastAt = 0L

    fun decide(json: String, now: Long): PushKind {
        val key = WatchPayload.contentKey(json)
        val changed = key != lastKey
        if (!changed && now - lastAt < WatchWire.HEARTBEAT_MS) return PushKind.SKIP
        lastKey = key
        lastAt = now
        return if (changed) PushKind.URGENT else PushKind.ROUTINE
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

    fun contentKey(json: String): String =
        runCatching { JSONObject(json).apply { remove("generatedAt") }.toString() }.getOrDefault(json)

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
