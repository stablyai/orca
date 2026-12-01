import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  agentSessionRunPlacement,
  type AgentSessionRunDaemon,
  type AgentSessionRunPlacement
} from '../../shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentSessionProcessIdentity } from '../../shared/agent-session/lifecycle/agent-session-record'
import { providerRelayChannel } from './provider-relay-channel'
import {
  forgetListedProviderRelayChat,
  keptProviderRelayOutstanding,
  listProviderRelayInstance,
  beginProviderRelayRunAsk,
  noteProviderRelayRunVerdict,
  providerRelayRunAskAwaitsProof,
  providerRelayRunAskCurrent,
  placeKeptProviderRelay,
  providerRelayMayKeep,
  providerRelayAgentReattachable
} from './provider-relay-launch-inventory'
import {
  providerRelayLaunchListing,
  providerRelayLaunchListingSpent,
  rememberLaunchListing
} from './provider-relay-launch-listing'
import {
  providerRelayAttachedByOther,
  sharedProviderRelayPartEnded
} from './provider-relay-shared-agents'
import { providerRelayRoute } from './provider-relay-route'
import { watchProviderRelayClient } from './provider-relay-instance-signals'
import { agentProvenGone, provenGone } from './provider-relay-exit-probes'
import {
  noteKeptProviderRelayUnderNewerOrca,
  providerRelayRebinding
} from './provider-relay-kept-rebind'
import {
  isNewerDaemonRelayClient,
  newerDaemonRelayClientInstance
} from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { providerRelayRequirementsMet } from '../daemon/protocol/daemon-provider-relay-protocol'

/** `kept`: its daemon start holds it. `gone`: proven ended. `unknown`: its daemon can't say yet. */
export type ProviderRelayRunLiveness = 'kept' | 'gone' | 'unknown'

export type ProviderRelayRunRecord = {
  sessionId: string
  provider: string
  location: { executionHostId: string }
  lastRunPlacement?: unknown
  /** The recorded owner (a store record's lease, or a conversation view's observation). */
  lease?: { ownerProcess: AgentSessionProcessIdentity | null }
  ownerObservation?: { ownerProcess: AgentSessionProcessIdentity | null }
}

const DEFAULT_WAIT_MS = 3_000
const CONNECT_WAIT_MS = 1_000

/**
 * Whether the chat's last run may still be running, decided only by where it ran: a run in this
 * app ended with its app; a relayed run is decided by its own daemon start, or, when that start
 * can't be reached, by its daemon and agent processes both proven gone. `fresh` asks the daemon
 * again (sends, failed attaches, retries after `unknown`). `observe` only reads the verdict: the
 * chat's recovery state (its reattach row, its unknown mark) is left to the chat's own asks.
 */
export async function providerRelayRunLiveness(
  record: ProviderRelayRunRecord,
  /** `atLaunch`: the launch's own pass over held chats, which reads the launch's listing. */
  options: { waitMs?: number; fresh?: boolean; observe?: boolean; atLaunch?: boolean } = {}
): Promise<ProviderRelayRunLiveness> {
  const waitMs = options.waitMs ?? DEFAULT_WAIT_MS
  const fresh = options.fresh === true
  if (options.observe === true) {
    return decide(record, waitMs, fresh, null)
  }
  const ask = beginProviderRelayRunAsk(record.sessionId)
  let verdict: ProviderRelayRunLiveness | null = null
  try {
    verdict = await decide(record, waitMs, fresh, ask, options.atLaunch === true)
    return verdict
  } finally {
    noteProviderRelayRunVerdict(record.sessionId, ask, verdict)
  }
}

async function decide(
  record: ProviderRelayRunRecord,
  waitMs: number,
  fresh: boolean,
  /** The ask's number; null observes only. */
  ask: number | null,
  atLaunch = false
): Promise<ProviderRelayRunLiveness> {
  const forget = (): void => {
    if (ask !== null && providerRelayRunAskCurrent(record.sessionId, ask)) {
      forgetListedProviderRelayChat(record.sessionId)
      noteKeptProviderRelayUnderNewerOrca(record.sessionId, false)
    }
  }
  const route = providerRelayRoute()
  const local = record.location.executionHostId === LOCAL_EXECUTION_HOST_ID
  const placement = currentPlacement(record)
  if (!route || !providerRelayMayKeep(record.provider, local) || placement?.kind !== 'relayed') {
    forget()
    return 'gone'
  }
  const client = await instanceClient(route.all, placement.daemon.instance, waitMs)
  // A startup reattach reads its start's launch listing; its failed attach asks fresh after.
  const rebinding = ask !== null && providerRelayRebinding(record.sessionId)
  // So does the launch's pass over its held chats, however many it saved: one listing per start.
  const launched =
    rebinding || atLaunch
      ? providerRelayLaunchListing(placement.daemon.instance, record.sessionId)
      : null
  // An aged-out launch listing is renewed by a full listing, so a slow startup still lists each
  // start about once per window rather than once per chat. Every other ask names its relay (asks
  // that overlap share one named listing), and a filtered answer never stands in for the start's
  // whole inventory.
  const renew = rebinding && !launched && !providerRelayLaunchListingSpent(record.sessionId)
  const listing =
    launched ??
    (client
      ? await withTimeout(
          listProviderRelayInstance(
            client,
            placement.daemon.instance,
            fresh,
            ask === null,
            renew ? undefined : placement.relayId
          ),
          waitMs,
          null
        )
      : null)
  if (renew) {
    rememberLaunchListing(placement.daemon.instance, listing)
  }
  if (client && listing) {
    const info = listing.get(placement.relayId)
    if (
      info &&
      keptProviderRelayOutstanding(info) &&
      !sharedProviderRelayPartEnded(record.sessionId, info)
    ) {
      // A relay needing what this build can't serve (or an integration it lacks) stays kept for a
      // newer app; its refusal says so.
      const usable =
        providerRelayRequirementsMet(info, !isNewerDaemonRelayClient(client)) &&
        (typeof info.agent !== 'string' || providerRelayAgentReattachable(info.agent))
      if (ask !== null && providerRelayRunAskCurrent(record.sessionId, ask)) {
        noteKeptProviderRelayUnderNewerOrca(record.sessionId, !usable)
      }
      if (usable && !providerRelayAttachedByOther(info) && ask !== null) {
        await placeKeptProviderRelay(
          record.sessionId,
          { channel: providerRelayChannel(client), info },
          ask
        )
      }
      return 'kept'
    }
    forget()
    return 'gone'
  }
  // Its daemon start can't answer: only both processes proven gone end the run. A daemon can lose
  // its endpoint and keep its agents, and a supervised agent may outlive its daemon for a grace.
  if (
    await processesProvenGone(
      ask === null
        ? null
        : {
            chatKey: record.sessionId,
            current: () => providerRelayRunAskAwaitsProof(record.sessionId, ask)
          },
      placement,
      waitMs
    )
  ) {
    forget()
    return 'gone'
  }
  if (ask !== null && providerRelayRunAskCurrent(record.sessionId, ask)) {
    // Its refusal says why: a newer Orca's daemon this app can't connect to needs an update.
    noteKeptProviderRelayUnderNewerOrca(
      record.sessionId,
      route.heldByNewerOrca?.(placement.daemon.instance) === true
    )
  }
  return 'unknown'
}

/**
 * The placement of the run the record's owner belongs to. A recorded owner that isn't the
 * placement's agent means a build that records no placement started a later run: the placement is
 * stale and names nothing.
 */
export function currentPlacement(record: ProviderRelayRunRecord): AgentSessionRunPlacement | null {
  const placement = agentSessionRunPlacement(record)
  const owner = record.lease?.ownerProcess ?? record.ownerObservation?.ownerProcess ?? null
  if (
    placement?.kind === 'relayed' &&
    owner &&
    (owner.pid !== placement.agent.pid || owner.spawnToken !== placement.agent.spawnToken)
  ) {
    return null
  }
  return placement
}

/** The connected client whose hello names this daemon start, if any answers in time. */
async function instanceClient(
  all: () => Promise<DaemonClient[]>,
  instance: string,
  waitMs: number
): Promise<DaemonClient | null> {
  const clients = await withTimeout(
    all().catch(() => []),
    waitMs,
    []
  )
  for (const client of clients) {
    watchProviderRelayClient(client)
  }
  const named = (client: DaemonClient) => client.getDaemonIdentity()?.launchNonce === instance
  const found = clients.find(named)
  if (found) {
    return found
  }
  // A client not connected yet has no hello to read; give each one short connect. A newer daemon
  // known to be another start stays unconnected: only one a chat here names is ever connected.
  const waiting = clients.filter(
    (client) =>
      client.getDaemonIdentity() === null &&
      (newerDaemonRelayClientInstance(client) ?? instance) === instance
  )
  await Promise.all(
    waiting.map((client) =>
      client.ensureConnectedWithin(Math.min(waitMs, CONNECT_WAIT_MS)).catch(() => {})
    )
  )
  return waiting.find(named) ?? null
}

/** One daemon start's proof, shared by every chat asking within 2 s; bounded by daemon starts. */
const DAEMON_PROOF_FRESH_MS = 2_000
const daemonProofs = new Map<string, { at: number; gone: Promise<boolean> }>()

function daemonProvenGone(daemon: AgentSessionRunDaemon, hostId: string): Promise<boolean> {
  const now = performance.now()
  const cached = daemonProofs.get(daemon.instance)
  if (cached && now - cached.at < DAEMON_PROOF_FRESH_MS) {
    return cached.gone
  }
  // Monotonic timestamps keep expiry in insertion order even if the wall clock changes.
  for (const [key, old] of daemonProofs) {
    if (now - old.at < DAEMON_PROOF_FRESH_MS) {
      break
    }
    daemonProofs.delete(key)
  }
  const gone = provenGone(
    { hostId, pid: daemon.pid, processStartTimeMs: Math.round(daemon.startedAtMs), spawnToken: '' },
    false
  )
  daemonProofs.delete(daemon.instance)
  daemonProofs.set(daemon.instance, { at: now, gone })
  return gone
}

async function processesProvenGone(
  asker: Parameters<typeof agentProvenGone>[0],
  placement: Extract<AgentSessionRunPlacement, { kind: 'relayed' }>,
  deadlineMs: number
): Promise<boolean> {
  const { daemon, agent } = placement
  // A live daemon decides alone; its agent is only probed once the daemon is proven gone.
  return (await daemonProvenGone(daemon, agent.hostId)) && agentProvenGone(asker, agent, deadlineMs)
}

/**
 * The host's answer for a chat about to start: its last run's liveness, asked fresh; a gone run the
 * host was holding settles before the gate returns. Without a host, `fallback` answers.
 */
let runGate: ((chatKey: string) => Promise<ProviderRelayRunLiveness>) | null = null

export function installProviderRelayRunGate(gate: typeof runGate): void {
  runGate = gate
}

export async function providerRelayRunGate(
  chatKey: string,
  fallback: ProviderRelayRunLiveness
): Promise<ProviderRelayRunLiveness> {
  return runGate ? runGate(chatKey).catch(() => 'unknown' as const) : fallback
}
