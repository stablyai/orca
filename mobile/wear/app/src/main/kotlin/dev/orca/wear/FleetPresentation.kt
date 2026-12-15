package dev.orca.wear

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

data class Counts(val needsInput: Int = 0, val working: Int = 0, val idle: Int = 0)

data class AgentRow(
    val key: String,
    val title: String,
    val subtitle: String,
    val status: SessionStatus,
    val detail: String?,
)

enum class Notice { PHONE_UNREACHABLE, STALE, HOSTS_OFFLINE }

/** What the app, tile and complication show, kept free of Android types so it is unit-testable. */
sealed interface FleetUi {
    /** No snapshot has ever arrived. */
    data class NoData(val phoneUnreachable: Boolean) : FleetUi

    data class Empty(val asOf: String, val notice: Notice?) : FleetUi

    data class Fleet(
        val counts: Counts,
        val rows: List<AgentRow>,
        val asOf: String,
        val notice: Notice?,
    ) : FleetUi
}

object FleetPresentation {
    const val STALE_AFTER_MS = 10 * 60_000L

    private fun rank(status: SessionStatus) = when (status) {
        SessionStatus.NEEDS_INPUT -> 0
        SessionStatus.WORKING -> 1
        SessionStatus.DONE, SessionStatus.IDLE -> 2
    }

    fun counts(snapshot: WatchSnapshot) = Counts(
        needsInput = snapshot.sessions.count { it.status == SessionStatus.NEEDS_INPUT },
        working = snapshot.sessions.count { it.status == SessionStatus.WORKING },
        idle = snapshot.sessions.count { rank(it.status) == 2 },
    )

    fun asOf(millis: Long, zone: ZoneId = ZoneId.systemDefault()): String =
        DateTimeFormatter.ofPattern("HH:mm").format(Instant.ofEpochMilli(millis).atZone(zone))

    fun toUi(
        snapshot: WatchSnapshot?,
        phoneReachable: Boolean,
        now: Long,
        zone: ZoneId = ZoneId.systemDefault(),
    ): FleetUi {
        if (snapshot == null) return FleetUi.NoData(phoneUnreachable = !phoneReachable)
        val notice = when {
            !phoneReachable -> Notice.PHONE_UNREACHABLE
            now - snapshot.generatedAt > STALE_AFTER_MS -> Notice.STALE
            snapshot.hosts.isNotEmpty() && snapshot.hosts.none { it.connection == HostConnection.CONNECTED } ->
                Notice.HOSTS_OFFLINE
            else -> null
        }
        val asOf = asOf(snapshot.generatedAt, zone)
        if (snapshot.sessions.isEmpty()) return FleetUi.Empty(asOf, notice)
        val promptTitles = snapshot.prompts.associate { it.promptId to it.title }
        val rows = snapshot.sessions
            .sortedWith(compareBy<WatchSession> { rank(it.status) }.thenByDescending { it.updatedAt })
            .map { session ->
                AgentRow(
                    key = session.key,
                    title = session.title,
                    subtitle = "${session.agent} · ${session.workspace}",
                    status = session.status,
                    detail = session.pendingPromptId?.let(promptTitles::get) ?: session.latest,
                )
            }
        return FleetUi.Fleet(counts(snapshot), rows, asOf, notice)
    }

    /** How many sessions wait on the user: 0 when none, and 0 before any snapshot arrives. */
    fun needsInputCount(snapshot: WatchSnapshot?): Int = snapshot?.let { counts(it).needsInput } ?: 0
}
