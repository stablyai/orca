import {
  countInProcessTerminals,
  listLiveDaemonSessionsWithProtocol
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import type { DaemonSessionInfo } from '../../daemon/protocol/daemon-session-info'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'

const UNVERIFIABLE: OrcadTerminalCensus = {
  liveSessions: null,
  startedSinceActivation: null,
  daemonProtocolVersion: null,
  inProcessSessions: null
}

export async function collectOrcadTerminalCensus(
  activatedAt: number,
  listSessions: (
    signal?: AbortSignal
  ) => Promise<DaemonSessionInfo[] | null> = listLiveDaemonSessionsWithProtocol,
  countInProcess: () => Promise<number> = countInProcessTerminals,
  /** A stopped caller's inventory is dropped, and a reply that still arrives is not walked. */
  signal?: AbortSignal
): Promise<OrcadTerminalCensus> {
  // Count in-process fallback terminals: daemon failure does not make restart safe.
  let inventory: [DaemonSessionInfo[] | null, number]
  try {
    inventory = await Promise.all([listSessions(signal), countInProcess()])
  } catch {
    signal?.throwIfAborted()
    return UNVERIFIABLE
  }
  signal?.throwIfAborted()
  const [sessions, inProcess] = inventory
  if (!sessions) {
    // A daemon that never started leaves terminals in-process; a forced update must still count them.
    return { ...UNVERIFIABLE, inProcessSessions: inProcess }
  }
  const timestampsKnown = sessions.every(
    (session) => Number.isFinite(session.createdAt) && session.createdAt > 0
  )
  const protocols = [...new Set(sessions.map((session) => session.protocolVersion))].sort(
    (a, b) => a - b
  )
  return {
    liveSessions: sessions.length + inProcess,
    // Fallback terminals lack creation times, so activation-relative counts remain unknown.
    startedSinceActivation:
      timestampsKnown && inProcess === 0
        ? sessions.filter((session) => session.createdAt >= activatedAt).length
        : null,
    // Older desktops read only the scalar, which cannot name mixed generations.
    daemonProtocolVersion: protocols.length === 1 ? protocols[0] : null,
    daemonProtocolVersions: protocols,
    inProcessSessions: inProcess
  }
}
