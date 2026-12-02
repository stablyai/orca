import {
  countInProcessTerminals,
  getDaemonProvider,
  getProviderRelayHostClients
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { listEveryDaemonGeneration } from '../../daemon/providers/lifecycle/daemon-provider-routing'
import { pruneDeadNewerProtocolHolds } from '../../daemon/providers/routing/daemon-newer-protocol-hold'
import type { SessionInfo } from '../../daemon/protocol/daemon-session-info'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import {
  countOutstandingRelays,
  outstandingRelaysByProtocol
} from '../daemon/orcad-finished-relays'
import { hasUnadoptedLazyRelaySocket } from '../daemon/orcad-relay-client-listings'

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
  /** Of liveRelays, the ones still blocking idle exit; undefined from a daemon before that count. */
  outstandingRelays?: number
}

/** Null unless every daemon generation answered. */
export async function listDaemonGenerations(): Promise<OrcadDaemonGenerationCensus[] | null> {
  const provider = getDaemonProvider()
  return provider
    ? listEveryDaemonGeneration(provider, async (adapter) => {
        const { sessions, liveRelays, runningRelays, outstandingRelays } =
          await adapter.listSessionsAndRelays()
        const identity = adapter.getDaemonIdentity()
        return [
          {
            protocolVersion: adapter.protocolVersion,
            daemonInstance: identity?.launchNonce ?? null,
            providerRelay: identity?.providerRelay === true,
            sessions,
            liveRelays,
            ...(runningRelays === undefined ? {} : { runningRelays }),
            ...(outstandingRelays === undefined ? {} : { outstandingRelays })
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

async function resolveOutstandingByProtocolForCensus(
  generations: readonly OrcadDaemonGenerationCensus[]
): Promise<ReadonlyMap<number, number> | null> {
  const hasLiveHeldNewer = await pruneDeadNewerProtocolHolds()
  const mayHaveSeparateRelayDaemon = generations.some(
    (generation) => generation.providerRelay === false
  )
  const allScalarKnown = generations.every(
    (generation) => generation.liveRelays === 0 || generation.outstandingRelays !== undefined
  )
  if (
    !hasLiveHeldNewer &&
    !mayHaveSeparateRelayDaemon &&
    allScalarKnown &&
    !(await hasUnadoptedLazyRelaySocket(getProviderRelayHostClients()))
  ) {
    const byProtocol = new Map<number, number>()
    for (const generation of generations) {
      const count = generation.liveRelays === 0 ? 0 : (generation.outstandingRelays ?? 0)
      if (count > 0) {
        byProtocol.set(
          generation.protocolVersion,
          (byProtocol.get(generation.protocolVersion) ?? 0) + count
        )
      }
    }
    return byProtocol
  }
  return outstandingRelaysByProtocol(generations)
}

export async function collectOrcadTerminalCensus(
  activatedAt: number,
  listGenerations: () => Promise<OrcadDaemonGenerationCensus[] | null> = listDaemonGenerations,
  countInProcess: () => Promise<number> = countInProcessTerminals,
  outstandingByProtocol: (
    generations: readonly OrcadDaemonGenerationCensus[]
  ) => Promise<ReadonlyMap<number, number> | null> = resolveOutstandingByProtocolForCensus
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

const hasHeldNewerRelayClients = (): Promise<boolean> => pruneDeadNewerProtocolHolds()

const defaultCountOutstandingForIdlePoll = (
  generations: readonly OrcadDaemonGenerationCensus[]
): Promise<number | null> => countOutstandingRelays(generations, { connectUnconnectedNewer: false })

/** Daemon terminals plus the kept chats still running or holding output; null if one can't say. */
export async function countLiveOrcadDaemonWork(
  listGenerations: () => Promise<OrcadDaemonGenerationCensus[] | null> = listDaemonGenerations,
  countOutstanding: (
    generations: readonly OrcadDaemonGenerationCensus[]
  ) => Promise<number | null> = defaultCountOutstandingForIdlePoll,
  hasHeldNewer: () => boolean | Promise<boolean> = hasHeldNewerRelayClients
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
  const knownOutstanding = generations.reduce(
    (sum, generation) =>
      sum + (generation.liveRelays === 0 ? 0 : (generation.outstandingRelays ?? 0)),
    0
  )
  if (knownOutstanding > 0) {
    return knownOutstanding
  }
  // Prune dead held-newer daemons so they never wedge idle shutdown; live/unverifiable ones stay conservative.
  if (await hasHeldNewer()) {
    return null
  }
  // A PTY-only daemon (e.g. Rust terminal host) reports liveRelays=0 while a separate relay daemon
  // may still host chats (whether desktop route is installed or a lazy relay socket exists on disk).
  const mayHaveSeparateRelayDaemon = generations.some(
    (generation) => generation.providerRelay === false
  )
  if (recorded === 0 && !mayHaveSeparateRelayDaemon) {
    return 0
  }
  // Current daemons report scalar outstandingRelays directly on listSessions: answer idle polls in
  // O(1) IPC without transferring full relay listings over unchanged unread/ended records.
  if (
    !mayHaveSeparateRelayDaemon &&
    generations.every(
      (generation) => generation.liveRelays === 0 || generation.outstandingRelays !== undefined
    )
  ) {
    return knownOutstanding
  }
  // Older daemons (omitting outstandingRelays) or a separate relay daemon need one fresh listing.
  const outstanding = await countOutstanding(generations).catch(() => null)
  return outstanding === null ? null : sessions + outstanding
}
