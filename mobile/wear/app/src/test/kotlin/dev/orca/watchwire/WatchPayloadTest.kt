package dev.orca.watchwire

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WatchPayloadTest {
    @Test
    fun jsNumbersCrossTheBridgeAsDoublesAndMustLeaveAsWholeIntegers() {
        val json = WatchPayload.toJson(
            mapOf("v" to 1.0, "generatedAt" to 1.7658E12, "nested" to listOf(mapOf("at" to 42.0), 0.5, "x", true, null)),
        )
        assertTrue(json, json.contains("\"generatedAt\":1765800000000"))
        assertTrue(json, json.contains("\"v\":1,") || json.contains("\"v\":1}"))
        assertTrue(json, json.contains("\"at\":42"))
        assertTrue(json, json.contains("0.5"))
        assertFalse(json, json.contains("E12"))
    }

    @Test
    fun parsesACommandIntoPlainMapsAndListsAndRejectsGarbage() {
        val command = WatchPayload.parseObject("""{"v":1,"id":"c1","type":"send","opts":{"a":[1,"b"]}}""")
        assertEquals("c1", command?.get("id"))
        assertEquals(mapOf("a" to listOf(1, "b")), command?.get("opts"))
        assertNull(WatchPayload.parseObject("[1]"))
        assertNull(WatchPayload.parseObject("{"))
    }

    @Test
    fun aFailureReplyHasTheStrictReplyShapeAndFallsBackToTheInvalidId() {
        assertEquals(
            mapOf("v" to 1, "id" to "c1", "ok" to false, "reason" to "phone_unavailable"),
            WatchPayload.parseObject(WatchPayload.failure("c1", "phone_unavailable")),
        )
        assertEquals("invalid", WatchPayload.parseObject(WatchPayload.failure("", "invalid"))?.get("id"))
    }

    @Test
    fun theGateSendsChangesAtOnceAndUnchangedSnapshotsOnlyAsAHeartbeat() {
        val gate = SnapshotGate()
        fun snap(at: Long, sessions: String) = """{"v":1,"generatedAt":$at,"sessions":$sessions}"""

        assertEquals(PushKind.URGENT, gate.decide(snap(1, "[]"), now = 0))
        assertEquals(PushKind.SKIP, gate.decide(snap(2, "[]"), now = 5_000))
        assertEquals(PushKind.URGENT, gate.decide(snap(3, "[1]"), now = 6_000))
        assertEquals(PushKind.SKIP, gate.decide(snap(4, "[1]"), now = 6_000 + WatchWire.HEARTBEAT_MS - 1))
        assertEquals(PushKind.ROUTINE, gate.decide(snap(5, "[1]"), now = 6_000 + WatchWire.HEARTBEAT_MS))
    }

    @Test
    fun aFailedPushIsRetriedEvenIfNothingChanged() {
        val gate = SnapshotGate()
        val snap = """{"v":1,"generatedAt":1}"""
        gate.decide(snap, now = 0)
        gate.reset()
        assertEquals(PushKind.URGENT, gate.decide(snap, now = 1))
    }
}
