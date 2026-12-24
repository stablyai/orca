import type { DaemonPtyAdapter } from '../../../daemon/providers/adapter/daemon-pty-adapter'
import type { DaemonSessionInfo } from '../../../daemon/protocol/daemon-session-info'
import { isTeammatePty } from '../../../runtime/terminal/records/pty-audience'

// Poll beyond the daemon's 5s SIGTERM-to-SIGKILL ladder to avoid false refusal reports.
// A window, not an attempt count: a wedged generation fails each listing only after the request timeout.
export const POLL_WINDOW_MS = 6_500
export const POLL_INTERVAL_MS = 100

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

type DaemonSessionListing = { sessions: DaemonSessionInfo[]; unlistedVersions: Set<number> }

export type ConfirmedDaemonSession = Pick<
  DaemonSessionInfo,
  'sessionId' | 'protocolVersion' | 'incarnationId'
>

// A generation that failed to list may still own sessions, so its silence is not "none".
export async function listSessionsOfEveryAdapter(
  adapters: readonly DaemonPtyAdapter[]
): Promise<DaemonSessionListing> {
  const results = await Promise.allSettled(
    adapters.map(async (adapter) => {
      const sessions = await adapter.listSessions()
      return sessions.map<DaemonSessionInfo>((s) => ({
        ...s,
        protocolVersion: adapter.protocolVersion
      }))
    })
  )
  return {
    sessions: results.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])),
    unlistedVersions: new Set(
      adapters
        .filter((_, index) => results[index].status === 'rejected')
        .map((adapter) => adapter.protocolVersion)
    )
  }
}

// The owner manages their own sessions; a teammate's own terminals are not theirs to list or kill.
export async function collectOwnerSessions(
  adapters: readonly DaemonPtyAdapter[]
): Promise<DaemonSessionListing> {
  const listed = await listSessionsOfEveryAdapter(adapters)
  return { ...listed, sessions: listed.sessions.filter((s) => !isTeammatePty(s.sessionId)) }
}

/** A reused id on another host or a respawned process is not the terminal the user confirmed. */
export function isConfirmedSession(
  live: ConfirmedDaemonSession,
  confirmed: ConfirmedDaemonSession
): boolean {
  return (
    live.sessionId === confirmed.sessionId &&
    live.protocolVersion === confirmed.protocolVersion &&
    live.incarnationId === confirmed.incarnationId
  )
}

/** Stops each session on the host that listed it; returns the ids not proven gone. */
export async function stopDaemonSessions(
  adapters: readonly DaemonPtyAdapter[],
  targets: readonly DaemonSessionInfo[]
): Promise<Set<string>> {
  let remainingIds = new Set(targets.map((session) => session.sessionId))
  if (remainingIds.size === 0) {
    return remainingIds
  }
  // Each session owns its kill ladder; one rejection must not abort the others.
  await Promise.allSettled(
    targets.map(async (session) => {
      // Current and legacy protocol versions must remain distinct to route to the owning adapter.
      const owner = adapters.find((a) => a.protocolVersion === session.protocolVersion)
      // Legacy/future adapters may use immediate; stuck sessions are reported as remaining.
      await owner?.shutdown(session.sessionId, { immediate: true })
    })
  )

  const pollDeadline = Date.now() + POLL_WINDOW_MS
  while (Date.now() < pollDeadline && remainingIds.size > 0) {
    await sleep(POLL_INTERVAL_MS)
    const polled = await listSessionsOfEveryAdapter(adapters)
    const listedIds = new Set(polled.sessions.map((session) => session.sessionId))
    // Per generation: an answer proves its own sessions' state; a failed one keeps the last confirmed state.
    remainingIds = new Set(
      targets
        .filter(
          (session) =>
            remainingIds.has(session.sessionId) &&
            (polled.unlistedVersions.has(session.protocolVersion) ||
              listedIds.has(session.sessionId))
        )
        .map((session) => session.sessionId)
    )
  }
  return remainingIds
}

/** Stops only confirmed sessions that an older host still owns; the current host is never asked. */
export async function stopConfirmedOlderHostSessions(
  adapters: readonly DaemonPtyAdapter[],
  currentProtocolVersion: number,
  confirmed: readonly ConfirmedDaemonSession[]
): Promise<{ killedCount: number; remainingCount: number }> {
  const olderHosts = adapters.filter((a) => a.protocolVersion < currentProtocolVersion)
  const { sessions, unlistedVersions } = await collectOwnerSessions(olderHosts)
  const targets = sessions.filter((live) => confirmed.some((c) => isConfirmedSession(live, c)))
  const uncheckedCount = confirmed.filter((c) => unlistedVersions.has(c.protocolVersion)).length
  const remainingIds = await stopDaemonSessions(olderHosts, targets)
  return {
    killedCount: targets.length - remainingIds.size,
    remainingCount: remainingIds.size + uncheckedCount
  }
}
