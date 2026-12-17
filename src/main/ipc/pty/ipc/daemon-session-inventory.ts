import { isTeammatePty } from '../../../runtime/terminal/records/pty-audience'
import { isHoldingForNewerProtocolDaemon } from '../../../daemon/providers/routing/daemon-newer-protocol-hold'
import type { DaemonPtyAdapter } from '../../../daemon/providers/adapter/daemon-pty-adapter'
import type { DaemonSessionInfo } from '../../../daemon/protocol/daemon-session-info'

// A generation that failed to list may still own sessions, so its silence is not "none".
export async function listSessionsOfEveryAdapter(
  adapters: DaemonPtyAdapter[]
): Promise<{ sessions: DaemonSessionInfo[]; unlistedVersions: Set<number> }> {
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

// With no adapter (failed startup) or a held newer-build daemon, unlisted sessions can survive.
export function listedEveryGeneration(
  adapters: DaemonPtyAdapter[],
  unlistedVersions: Set<number>
): boolean {
  return adapters.length > 0 && unlistedVersions.size === 0 && !isHoldingForNewerProtocolDaemon()
}

// The owner manages their own sessions; a teammate's own terminals are not theirs to list or kill.
export async function collectOwnerSessions(
  adapters: DaemonPtyAdapter[]
): Promise<{ sessions: DaemonSessionInfo[]; unlistedVersions: Set<number> }> {
  const listed = await listSessionsOfEveryAdapter(adapters)
  return { ...listed, sessions: listed.sessions.filter((s) => !isTeammatePty(s.sessionId)) }
}
