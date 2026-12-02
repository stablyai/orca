import {
  countInProcessTerminals,
  getDaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { listEveryDaemonGeneration } from '../../daemon/providers/lifecycle/daemon-provider-routing'
import { newerDaemonRelayClients } from '../../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import type { SessionInfo } from '../../daemon/protocol/daemon-session-info'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import {
  countOutstandingRelays,
  outstandingRelaysByProtocol
} from '../daemon/orcad-finished-relays'
import { providerRelayRoute } from '../../provider-relay/provider-relay-route'

/** One daemon generation's live terminals and the chat agents it keeps, from one atomic reply. */
export type OrcadDaemonGenerationCensus = {
  protocolVersion: number
  /** Daemon incarnation nonce from hello; used to verify same-start when listing relays. */
  daemonInstance?: string | null
  /** Whether this generation's daemon hosts chat relays (false for a PTY-only Rust daemon). */
  providerRelay?: boolean
  sessions: SessionInfo[]
  liveRelays: number
  /** Of those relays, the ones whose agent still runs; undefined from a daemon before that count. */
  runningRelays?: number
}

/** Null unless every daemon generation answered. */
export async function listDaemonGenerations(): Promise<OrcadDaemonGenerationCensus[] | null> {
  const provider = getDaemonProvider()
  return provider
    ? listEveryDaemonGeneration(provider, async (adapter) => {
        const { sessions, liveRelays, runningRelays } = await adapter.listSessionsAndRelays()
        const identity = adapter.getDaemonIdentity()
        return [
          {
            protocolVersion: adapter.protocolVersion,
            daemonInstance: identity?.launchNonce ?? null,
            providerRelay: identity?.providerRelay === true,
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
  outstandingByProtocol: (
    generations: readonly OrcadDaemonGenerationCensus[]
  ) => Promise<ReadonlyMap<number, number> | null> = outstandingRelaysByProtocol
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
  const relaysByProtocol = await outstandingByProtocol(generations).catch(() => null)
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

export type NewerRelayClientState = 'none' | 'connected' | 'unconnected'

function defaultNewerRelayState(): NewerRelayClientState {
  const clients = newerDaemonRelayClients()
  if (clients.length === 0) {
    return 'none'
  }
  return clients.every((client) => client.isConnected()) ? 'connected' : 'unconnected'
}

const defaultCountOutstandingForIdlePoll = (
  generations: readonly OrcadDaemonGenerationCensus[]
): Promise<number | null> => countOutstandingRelays(generations, { connectUnconnectedNewer: false })

/** Daemon terminals plus the kept chats still running or holding output; null if one can't say. */
export async function countLiveOrcadDaemonWork(
  listGenerations: () => Promise<OrcadDaemonGenerationCensus[] | null> = listDaemonGenerations,
  countOutstanding: (
    generations: readonly OrcadDaemonGenerationCensus[]
  ) => Promise<number | null> = defaultCountOutstandingForIdlePoll,
  newerRelayState: () => NewerRelayClientState = defaultNewerRelayState,
  hasRelayRoute: () => boolean = () => providerRelayRoute() !== null
): Promise<number | null> {
  const generations = await listGenerations()
  if (!generations) {
    return null
  }
  const sessions = generations.reduce((sum, generation) => sum + generation.sessions.length, 0)
  const recorded = generations.reduce((sum, generation) => sum + generation.liveRelays, 0)
  // Steady checks stay on the fast count path: a live terminal or a running relay already answers
  // without listing relay rows.
  const endedOnlyRecords = generations.every(
    (generation) => generation.liveRelays === 0 || generation.runningRelays === 0
  )
  if (sessions > 0) {
    return sessions + recorded
  }
  if (recorded > 0 && !endedOnlyRecords) {
    return recorded
  }
  const newer = newerRelayState()
  // Never cold-connect untouched held newer daemons on steady idle polls; stay conservative (unknown).
  if (newer === 'unconnected') {
    return null
  }
  // A PTY-only daemon (e.g. Rust terminal host) reports liveRelays=0 while a separate relay daemon
  // on the route may still host chats.
  const mayHaveSeparateRelayDaemon =
    hasRelayRoute() && generations.some((generation) => generation.providerRelay === false)
  if (recorded === 0 && newer === 'none' && !mayHaveSeparateRelayDaemon) {
    return 0
  }
  // Ended-only records, a connected newer daemon, or a separate relay daemon need one fresh listing.
  const outstanding = await countOutstanding(generations).catch(() => null)
  return outstanding === null ? null : sessions + outstanding
}
