import {
  countInProcessTerminals,
  getDaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { listEveryDaemonGeneration } from '../../daemon/providers/lifecycle/daemon-provider-routing'
import type { SessionInfo } from '../../daemon/protocol/daemon-session-info'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import {
  countSettledOutstandingRelays,
  outstandingRelaysByProtocol
} from '../daemon/orcad-finished-relays'
import { providerRelayActivityRevision } from '../../provider-relay/provider-relay-channel'

/** One daemon generation's live terminals and the chat agents it keeps, from one atomic reply. */
export type OrcadDaemonGenerationCensus = {
  protocolVersion: number
  sessions: SessionInfo[]
  liveRelays: number
  /** Of those relays, the ones whose agent still runs; undefined from a daemon before that count. */
  runningRelays?: number
}

/** Null unless every daemon generation answered. */
async function listDaemonGenerations(): Promise<OrcadDaemonGenerationCensus[] | null> {
  const provider = getDaemonProvider()
  return provider
    ? listEveryDaemonGeneration(provider, async (adapter) => {
        const { sessions, liveRelays, runningRelays } = await adapter.listSessionsAndRelays()
        return [
          {
            protocolVersion: adapter.protocolVersion,
            sessions,
            liveRelays,
            ...(runningRelays === undefined ? {} : { runningRelays })
          }
        ]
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
  outstandingByProtocol: () => Promise<ReadonlyMap<
    number,
    number
  > | null> = outstandingRelaysByProtocol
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
  // Every relay generation the host reaches (a newer Orca's daemon too, which the terminal
  // adapters don't list) counts; one that can't answer leaves the census unverifiable.
  const relaysByProtocol = await outstandingByProtocol().catch(() => null)
  if (relaysByProtocol === null) {
    return { ...UNVERIFIABLE, inProcessSessions: inProcess }
  }
  const liveRelays = [...relaysByProtocol.values()].reduce((sum, count) => sum + count, 0)
  const timestampsKnown = sessions.every(
    (session) => Number.isFinite(session.createdAt) && session.createdAt > 0
  )
  // Every daemon holding work names its protocol, a relay-only newer one too: an update's
  // crossing check must see the daemon a kept chat runs under.
  const protocols = [
    ...new Set([
      ...generations
        .filter((generation) => generation.sessions.length > 0)
        .map((generation) => generation.protocolVersion),
      ...relaysByProtocol.keys()
    ])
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

/** The last ended-only answer, for the same daemon records and no relay request since. */
let endedOnly: { records: string; revision: number; outstanding: number } | null = null

/** Daemon terminals plus the kept chats still running or holding output; null if one can't say. */
export async function countLiveOrcadDaemonWork(
  listGenerations: () => Promise<OrcadDaemonGenerationCensus[] | null> = listDaemonGenerations,
  countOutstanding: () => Promise<{
    count: number
    settled: boolean
  } | null> = countSettledOutstandingRelays,
  activityRevision: () => number = providerRelayActivityRevision
): Promise<number | null> {
  const generations = await listGenerations()
  if (!generations) {
    return null
  }
  const sessions = generations.reduce((sum, generation) => sum + generation.sessions.length, 0)
  const recorded = generations.reduce((sum, generation) => sum + generation.liveRelays, 0)
  // Idle checks poll this: a live terminal or a running agent (from the same census reply) already
  // answers busy, so only a daemon holding nothing but ended records is listed to tell unread
  // output from finished. A daemon that doesn't say how many run counts every record.
  const endedOnlyRecords = generations.every(
    (generation) => generation.liveRelays === 0 || generation.runningRelays === 0
  )
  if (sessions > 0 || recorded === 0 || !endedOnlyRecords) {
    return sessions + recorded
  }
  // Settled ended records change only when the daemon's counts do or a request (an attach reading
  // their output, an ack, a close) reaches it: until then the last answer stands, so a host held by
  // unread output isn't re-listed every check. An agent still draining its output, or an
  // unanswered listing, is asked again.
  const records = generations
    .map((generation) => `${generation.protocolVersion}:${generation.liveRelays}`)
    .join(',')
  const revision = activityRevision()
  let outstanding: number | null = null
  if (endedOnly?.records === records && endedOnly.revision === revision) {
    outstanding = endedOnly.outstanding
  } else {
    const counted = await countOutstanding().catch(() => null)
    outstanding = counted?.count ?? null
    endedOnly = counted?.settled ? { records, revision, outstanding: counted.count } : null
  }
  return sessions + (outstanding === null ? recorded : Math.min(recorded, outstanding))
}
