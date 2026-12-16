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

    private fun snap(at: Long, sessions: String = "[]", prompts: String = "[]") =
        """{"v":1,"generatedAt":$at,"hosts":[{"hostId":"h","name":"mac","connection":"connected"}],""" +
            """"sessions":$sessions,"prompts":$prompts,"feed":[{"id":"f$at","at":$at}]}"""

    private fun session(updatedAt: Long, status: String = "working", latest: String = "building") =
        """{"key":"k","hostId":"h","title":"t","agent":"claude","workspace":"api","status":"$status",""" +
            """"latest":"$latest","updatedAt":$updatedAt,"canSend":true}"""

    @Test
    fun theGatePushesChangesAtOnceAndUnchangedSnapshotsOnlyAsAHeartbeat() {
        val gate = SnapshotGate()
        assertTrue(gate.shouldPush(snap(1), now = 0))
        assertFalse(gate.shouldPush(snap(2), now = 5_000))
        assertTrue(gate.shouldPush(snap(3, "[${session(1)}]"), now = 6_000))
        assertFalse(gate.shouldPush(snap(4, "[${session(1)}]"), now = 6_000 + WatchWire.HEARTBEAT_MS - 1))
        assertTrue(gate.shouldPush(snap(5, "[${session(1)}]"), now = 6_000 + WatchWire.HEARTBEAT_MS))
    }

    @Test
    fun volatileStampsAndFieldsTheWatchNeverShowsDoNotCountAsAChange() {
        val gate = SnapshotGate()
        assertTrue(gate.shouldPush(snap(1, "[${session(1)}]"), now = 0))
        // updatedAt, generatedAt and the feed move while the agent streams; none are rendered.
        assertFalse(gate.shouldPush(snap(2, "[${session(900)}]"), now = 2_000))
        assertFalse(gate.shouldPush(snap(3, "[${session(901)}]"), now = 4_000))
    }

    @Test
    fun aChangeToAnythingTheWatchRendersIsPushed() {
        val gate = SnapshotGate()
        assertTrue(gate.shouldPush(snap(1, "[${session(1)}]"), now = 0))
        assertTrue(gate.shouldPush(snap(2, "[${session(2, status = "needs-input")}]"), now = 1))
        assertTrue(gate.shouldPush(snap(3, "[${session(3, status = "needs-input", latest = "run it?")}]"), now = 2))
        assertTrue(gate.shouldPush(snap(4, "[${session(4, "needs-input", "run it?")}]", """[{"promptId":"p","title":"Allow?"}]"""), now = 3))
        assertFalse(gate.shouldPush(snap(5, "[${session(5, "needs-input", "run it?")}]", """[{"promptId":"p","title":"Allow?"}]"""), now = 4))
    }

    @Test
    fun aFailedPushIsRetriedEvenIfNothingChanged() {
        val gate = SnapshotGate()
        val snap = """{"v":1,"generatedAt":1}"""
        gate.shouldPush(snap, now = 0)
        gate.reset()
        assertTrue(gate.shouldPush(snap, now = 1))
    }
}
