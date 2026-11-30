import {
  countInProcessTerminals,
  getDaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { listEveryDaemonGeneration } from '../../daemon/providers/lifecycle/daemon-provider-routing'
import type { SessionInfo } from '../../daemon/protocol/daemon-session-info'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { countOutstandingRelays } from '../daemon/orcad-finished-relays'

/** One daemon generation's live terminals and the chat agents it keeps, from one atomic reply. */
export type OrcadDaemonGenerationCensus = {
  protocolVersion: number
  sessions: SessionInfo[]
  liveRelays: number
}

/** Null unless every daemon generation answered. */
async function listDaemonGenerations(): Promise<OrcadDaemonGenerationCensus[] | null> {
  const provider = getDaemonProvider()
  return provider
    ? listEveryDaemonGeneration(provider, async (adapter) => {
        const { sessions, liveRelays } = await adapter.listSessionsAndRelays()
        return [{ protocolVersion: adapter.protocolVersion, sessions, liveRelays }]
      })
    : null
}

const UNVERIFIABLE: OrcadTerminalCensus = {
  liveSessions: null,
  startedSinceActivation: null,
  daemonProtocolVersion: null,
  inProcessSessions: null
}

export async function collectOrcadTerminalCensus(
  activatedAt: number,
  listGenerations: () => Promise<OrcadDaemonGenerationCensus[] | null> = listDaemonGenerations,
  countInProcess: () => Promise<number> = countInProcessTerminals,
  countOutstanding: () => Promise<number | null> = countOutstandingRelays
): Promise<OrcadTerminalCensus> {
  // Count in-process fallback terminals: daemon failure does not make restart safe.
  let inventory: [OrcadDaemonGenerationCensus[] | null, number]
  try {
    inventory = await Promise.all([listGenerations(), countInProcess()])
  } catch {
    return UNVERIFIABLE
  }
  const [generations, inProcess] = inventory
  if (!generations) {
    // A daemon that never started leaves terminals in-process; a forced update must still count them.
    return { ...UNVERIFIABLE, inProcessSessions: inProcess }
  }
  const sessions = generations.flatMap((generation) => generation.sessions)
  // Kept chat agents live in the daemon like terminals: every stop, restart and update keeps it.
  const recorded = generations.reduce((sum, generation) => sum + generation.liveRelays, 0)
  const outstanding = recorded > 0 ? await countOutstanding().catch(() => null) : 0
  const liveRelays = outstanding === null ? recorded : Math.min(recorded, outstanding)
  const timestampsKnown = sessions.every(
    (session) => Number.isFinite(session.createdAt) && session.createdAt > 0
  )
  const protocols = [
    ...new Set(
      generations
        .filter(
          (generation) =>
            generation.sessions.length + (liveRelays > 0 ? generation.liveRelays : 0) > 0
        )
        .map((generation) => generation.protocolVersion)
    )
  ].sort((a, b) => a - b)
  return {
    liveSessions: sessions.length + liveRelays + inProcess,
    // Terminals only: fallback terminals lack creation times, so activation-relative counts remain unknown.
    startedSinceActivation:
      timestampsKnown && inProcess === 0
        ? sessions.filter((session) => session.createdAt >= activatedAt).length
        : null,
    // Older desktops read only the scalar, which cannot name mixed generations.
    daemonProtocolVersion: protocols.length === 1 ? protocols[0] : null,
    daemonProtocolVersions: protocols,
    inProcessSessions: inProcess,
    liveRelays
  }
}

/** Daemon terminals plus the kept chats still running or holding output; null if one can't say. */
export async function countLiveOrcadDaemonWork(
  listGenerations: () => Promise<OrcadDaemonGenerationCensus[] | null> = listDaemonGenerations,
  countOutstanding: () => Promise<number | null> = countOutstandingRelays
): Promise<number | null> {
  const generations = await listGenerations()
  if (!generations) {
    return null
  }
  const sessions = generations.reduce((sum, generation) => sum + generation.sessions.length, 0)
  const recorded = generations.reduce((sum, generation) => sum + generation.liveRelays, 0)
  const outstanding = recorded > 0 ? await countOutstanding().catch(() => null) : 0
  return sessions + (outstanding === null ? recorded : Math.min(recorded, outstanding))
}
