package dev.orca.wear

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SnapshotCodecTest {
    // Shaped like buildWatchSnapshot output in mobile/src/watch/watch-snapshot.ts, with fields this build ignores.
    private val phoneSnapshot = """
        {"v":1,"generatedAt":1765800000000,
         "hosts":[{"hostId":"h1","name":"studio","connection":"connected"}],
         "sessions":[
           {"key":"h1|chat|s1","hostId":"h1","title":"Fix login","agent":"claude","workspace":"api",
            "status":"needs-input","latest":"Run tests?","toolName":"Bash","updatedAt":1765799990000,
            "canSend":true,"pendingPromptId":"p1"},
           {"key":"h1|term|t1","hostId":"h1","title":"Build","agent":"codex","workspace":"web",
            "status":"working","updatedAt":1765799000000,"canSend":false}],
         "prompts":[{"hostId":"h1","promptId":"p1","sessionKey":"h1|chat|s1","kind":"permission",
            "title":"Allow Bash?","options":[{"optionId":"o1","label":"Allow","role":"approve"}],"createdAt":1765799990000}],
         "feed":[{"id":"f1","hostId":"h1","title":"t","body":"b","at":1765799990000,"kind":"needs-input"}]}
    """.trimIndent()

    @Test
    fun decodesTheContractShapeAndIgnoresWhatItDoesNotShow() {
        val snapshot = checkNotNull(SnapshotCodec.decode(phoneSnapshot))
        assertEquals(1765800000000, snapshot.generatedAt)
        assertEquals(SessionStatus.NEEDS_INPUT, snapshot.sessions[0].status)
        assertEquals("p1", snapshot.sessions[0].pendingPromptId)
        assertEquals("Allow Bash?", snapshot.prompts[0].title)
        assertEquals(HostConnection.CONNECTED, snapshot.hosts[0].connection)
    }

    @Test
    fun anUnknownStatusFromANewerPhoneDegradesToIdleInsteadOfDroppingTheSnapshot() {
        val snapshot = SnapshotCodec.decode(phoneSnapshot.replace("\"working\"", "\"paused\""))
        assertEquals(SessionStatus.IDLE, snapshot?.sessions?.get(1)?.status)
    }

    @Test
    fun refusesAnUnknownVersionAndMalformedText() {
        assertNull(SnapshotCodec.decode(phoneSnapshot.replace("\"v\":1", "\"v\":2")))
        assertNull(SnapshotCodec.decode("{\"v\":1,"))
        assertNull(SnapshotCodec.decode(null))
    }

    @Test
    fun aRefreshReplyCarriesTheSnapshotAndAFailureCarriesNone() {
        val ok = """{"v":1,"id":"c1","ok":true,"snapshot":$phoneSnapshot}"""
        assertEquals(1765800000000, SnapshotCodec.decodeReply(ok)?.generatedAt)
        assertNull(SnapshotCodec.decodeReply("""{"v":1,"id":"c1","ok":true}"""))
        assertNull(SnapshotCodec.decodeReply("""{"v":1,"id":"c1","ok":false,"reason":"phone_unavailable"}"""))
        assertNull(SnapshotCodec.decodeReply("not json"))
    }

    @Test
    fun anOlderSnapshotNeverReplacesANewerOne() {
        val newer = checkNotNull(SnapshotCodec.decode(phoneSnapshot))
        val older = newer.copy(generatedAt = newer.generatedAt - 1)
        assertTrue(newer.supersedes(older))
        assertTrue(!older.supersedes(newer))
        assertTrue(older.supersedes(null))
    }

    @Test
    fun aDataItemAfterAPhoneClockStepBackStillReplacesTheCacheButAStaleReplyDoesNot() {
        val cached = checkNotNull(SnapshotCodec.decode(phoneSnapshot))
        val afterRewind = cached.copy(generatedAt = cached.generatedAt - 3_600_000)
        assertTrue(afterRewind.replaces(cached, fromRefreshReply = false))
        assertTrue(!afterRewind.replaces(cached, fromRefreshReply = true))
        assertTrue(cached.replaces(afterRewind, fromRefreshReply = true))
    }

    @Test
    fun promptDetailFromThePhoneIsNeverWrittenToTheCache() {
        val withDetail = phoneSnapshot.replace(""""title":"Allow Bash?",""", """"title":"Allow Bash?","detail":"rm -rf build",""")
        val cached = SnapshotCodec.encode(checkNotNull(SnapshotCodec.decode(withDetail)))
        assertTrue(cached, !cached.contains("rm -rf") && !cached.contains("detail"))
    }

    @Test
    fun theCacheRoundTripKeepsEverythingTheWatchShows() {
        val snapshot = checkNotNull(SnapshotCodec.decode(phoneSnapshot))
        assertEquals(snapshot, SnapshotCodec.decode(SnapshotCodec.encode(snapshot)))
    }
}
