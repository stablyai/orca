package dev.orca.wear

import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FleetPresentationTest {
    private val now = 1_765_800_000_000L
    private val utc = ZoneOffset.UTC

    private fun session(key: String, status: SessionStatus, updatedAt: Long, pending: String? = null) =
        WatchSession(
            key = key, hostId = "h1", title = key, agent = "claude", workspace = "api",
            status = status, latest = "latest $key", updatedAt = updatedAt, pendingPromptId = pending,
        )

    private fun snapshot(
        vararg sessions: WatchSession,
        generatedAt: Long = now,
        hosts: List<WatchHost> = listOf(WatchHost("h1", "studio", HostConnection.CONNECTED)),
        prompts: List<WatchPrompt> = emptyList(),
    ) = WatchSnapshot(v = 1, generatedAt = generatedAt, hosts = hosts, sessions = sessions.toList(), prompts = prompts)

    @Test
    fun needsYouComesFirstThenWorkingThenTheRestNewestFirst() {
        val ui = FleetPresentation.toUi(
            snapshot(
                session("idle-new", SessionStatus.IDLE, 50),
                session("working", SessionStatus.WORKING, 10),
                session("needs-old", SessionStatus.NEEDS_INPUT, 1),
                session("done-old", SessionStatus.DONE, 5),
                session("needs-new", SessionStatus.NEEDS_INPUT, 9),
            ),
            phoneReachable = true, now = now, zone = utc,
        ) as FleetUi.Fleet
        assertEquals(
            listOf("needs-new", "needs-old", "working", "idle-new", "done-old"),
            ui.rows.map { it.key },
        )
        assertEquals(Counts(needsInput = 2, working = 1, idle = 2), ui.counts)
    }

    @Test
    fun aWaitingSessionShowsItsPromptAndOthersShowTheirLatestLine() {
        val prompts = listOf(WatchPrompt("p1", "k1", "Allow Bash?"))
        val ui = FleetPresentation.toUi(
            snapshot(
                session("k1", SessionStatus.NEEDS_INPUT, 2, pending = "p1"),
                session("k2", SessionStatus.WORKING, 1),
                prompts = prompts,
            ),
            phoneReachable = true, now = now, zone = utc,
        ) as FleetUi.Fleet
        assertEquals(listOf("Allow Bash?", "latest k2"), ui.rows.map { it.detail })
    }

    @Test
    fun noticePrefersAnUnreachablePhoneOverStaleDataOverOfflineComputers() {
        val offline = listOf(WatchHost("h1", "studio", HostConnection.OFFLINE))
        val stale = now - FleetPresentation.STALE_AFTER_MS - 1
        val one = session("k", SessionStatus.WORKING, 1)
        fun notice(s: WatchSnapshot, reachable: Boolean) =
            (FleetPresentation.toUi(s, reachable, now, utc) as FleetUi.Fleet).notice

        assertEquals(Notice.PHONE_UNREACHABLE, notice(snapshot(one, generatedAt = stale, hosts = offline), false))
        assertEquals(Notice.STALE, notice(snapshot(one, generatedAt = stale, hosts = offline), true))
        assertEquals(Notice.HOSTS_OFFLINE, notice(snapshot(one, hosts = offline), true))
        assertEquals(null, notice(snapshot(one), true))
    }

    @Test
    fun noSnapshotAndNoSessionsAreDistinctStates() {
        assertEquals(FleetUi.NoData(phoneUnreachable = true), FleetPresentation.toUi(null, false, now, utc))
        assertTrue(FleetPresentation.toUi(snapshot(), true, now, utc) is FleetUi.Empty)
    }

    @Test
    fun theComplicationCountsOnlySessionsWaitingOnTheUser() {
        val s = snapshot(session("a", SessionStatus.NEEDS_INPUT, 1), session("b", SessionStatus.WORKING, 2))
        assertEquals(1, FleetPresentation.needsInputCount(s, now))
    }

    @Test
    fun theComplicationHasNoDataRatherThanAZeroWhenThereIsNoSnapshotOrItIsStale() {
        val fresh = snapshot(generatedAt = now)
        assertEquals(0, FleetPresentation.needsInputCount(fresh, now))
        assertEquals(0, FleetPresentation.needsInputCount(fresh, now + FleetPresentation.STALE_AFTER_MS))
        assertNull(FleetPresentation.needsInputCount(null, now))
        assertNull(FleetPresentation.needsInputCount(fresh, now + FleetPresentation.STALE_AFTER_MS + 1))
    }

    @Test
    fun surfacesRefreshOnlyWhenTheirCountsChangeOrTheyWereShowingNoData() {
        val working = session("a", SessionStatus.WORKING, 1)
        val before = snapshot(working, generatedAt = now)
        val heartbeat = snapshot(working.copy(updatedAt = 99, latest = "more output"), generatedAt = now + 60_000)
        val blocked = snapshot(working.copy(status = SessionStatus.NEEDS_INPUT), generatedAt = now + 2_000)
        assertTrue(FleetPresentation.surfacesChanged(null, before, now))
        assertFalse(FleetPresentation.surfacesChanged(before, heartbeat, now + 60_000))
        assertTrue(FleetPresentation.surfacesChanged(before, blocked, now + 2_000))
        // The cached one had gone stale, so the complication was showing no data: refresh on recovery.
        assertTrue(FleetPresentation.surfacesChanged(before, heartbeat, now + FleetPresentation.STALE_AFTER_MS + 1))
    }
}
