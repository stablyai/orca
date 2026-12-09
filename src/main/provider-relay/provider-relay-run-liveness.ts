export { unroutedProviderRelayRunLiveness } from './provider-relay-unrouted-run-liveness'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  relayedPlacementRootExited,
  type AgentSessionRunPlacement
} from '../../shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentSessionDeathEvidence } from '../../shared/agent-session/lifecycle/leases/agent-session-death-evidence'
import type { AgentSessionProcessIdentity } from '../../shared/agent-session/lifecycle/agent-session-record'
import { providerRelayChannel, providerRelayChannelBound } from './provider-relay-channel'
import { hasAttachedProviderRelayId } from './provider-relay-attached-agents'
import { retainProviderRelayObservation, settleProviderRelay } from './provider-relay-ownership'
import {
  fenceOlderProviderRelayRunPlacements,
  forgetListedProviderRelayChat,
  keptProviderRelayAttachable,
  keptProviderRelayOutstanding,
  lookupProviderRelayInstance,
  beginProviderRelayRunAsk,
  noteProviderRelayRunVerdict,
  providerRelayRunAskAwaitsProof,
  providerRelayRunAskCurrent,
  placeKeptProviderRelay,
  providerRelayMayKeep,
  providerRelayAgentReattachable
} from './provider-relay-launch-inventory'
import {
  providerRelayAttachedByOther,
  sharedProviderRelayPartEnded
} from './provider-relay-shared-agents'
import { providerRelayRoute } from './provider-relay-route'
import { watchProviderRelayClient } from './provider-relay-instance-signals'
import { agentProvenGone, provenGone } from './provider-relay-exit-probes'
import { settleEndedProviderRelayTree } from './provider-relay-ended-tree-proof'
import { currentPlacement } from './provider-relay-placed-records'
import { noteKeptProviderRelayUnderNewerOrca } from './provider-relay-kept-rebind'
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
  location: { executionHostId: string; wslDistro?: string | null }
  lastRunPlacement?: unknown
  /** The recorded owner (a store record's lease, or a conversation view's observation). */
  lease?: {
    ownerProcess: AgentSessionProcessIdentity | null
    deathEvidence?: AgentSessionDeathEvidence | null
  }
  ownerObservation?: {
    ownerProcess: AgentSessionProcessIdentity | null
    deathEvidence?: AgentSessionDeathEvidence | null
  }
}

const DEFAULT_WAIT_MS = 3_000
const CONNECT_WAIT_MS = 1_000

export type ProviderRelayRunGateOptions = {
  /** Require daemon/app subtree-close proof before treating an exited relay as gone (e.g. chat delete). */
  requireTreeCloseProof?: boolean
}

/**
 * Whether the chat's last run may still be running, decided only by where it ran: a run in this
 * app ended with its app; a relayed run is decided by its own daemon start, or, when that start
 * can't be reached, by its daemon and agent processes both proven gone. `fresh` asks the daemon
 * again (sends, failed attaches, retries after `unknown`). An `observe` read leaves the chat's
 * recovery state to its own asks while accounting for the relay owner in lifecycle checks.
 */
export async function providerRelayRunLiveness(
  record: ProviderRelayRunRecord,
  options: {
    waitMs?: number
    fresh?: boolean
    observe?: boolean
    requireTreeCloseProof?: boolean
  } = {}
): Promise<ProviderRelayRunLiveness> {
  const waitMs = options.waitMs ?? DEFAULT_WAIT_MS
  const fresh = options.fresh === true
  const requireTreeCloseProof = options.requireTreeCloseProof === true
  if (options.observe === true) {
    return decide(record, waitMs, fresh, null, requireTreeCloseProof)
  }
  const ask = beginProviderRelayRunAsk(record.sessionId)
  let verdict: ProviderRelayRunLiveness | null = null
  try {
    verdict = await decide(record, waitMs, fresh, ask, requireTreeCloseProof)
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
  requireTreeCloseProof: boolean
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
  const settleOwnRetention = retainProviderRelayObservation(
    placement.daemon.instance,
    placement.relayId,
    requireTreeCloseProof
  )
  const client = await instanceClient(route.all, placement.daemon.instance, waitMs)
  const listed = client
    ? await withTimeout(
        lookupProviderRelayInstance(
          client,
          placement.daemon.instance,
          placement.relayId,
          fresh,
          ask === null
        ),
        waitMs,
        null
      )
    : null
  if (client && listed) {
    const { reportsOutputEnded } = listed
    const info =
      listed.info &&
      (requireTreeCloseProof
        ? await settleEndedProviderRelayTree(
            listed.info,
            placement.agent,
            waitMs,
            record.location.wslDistro ? undefined : { client, instance: placement.daemon.instance }
          )
        : listed.info)
    if (
      info &&
      (keptProviderRelayOutstanding(info) ||
        keptProviderRelayAttachable(info, reportsOutputEnded, placement.daemon.instance) ||
        (requireTreeCloseProof && info.treeCloseUnproven === true)) &&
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
      const locallyBound =
        providerRelayChannelBound(client, info.relayId) ||
        hasAttachedProviderRelayId(info.chatKey, info.relayId)
      const heldByOther =
        providerRelayAttachedByOther(info, locallyBound) &&
        keptProviderRelayAttachable(info, reportsOutputEnded, placement.daemon.instance)
      if (ask !== null) {
        if (usable && !heldByOther) {
          await placeKeptProviderRelay(
            record.sessionId,
            {
              channel: providerRelayChannel(client),
              info,
              daemonInstance: placement.daemon.instance,
              reportsOutputEnded
            },
            ask
          )
        } else if (providerRelayRunAskCurrent(record.sessionId, ask)) {
          fenceOlderProviderRelayRunPlacements(record.sessionId, ask)
          forgetListedProviderRelayChat(record.sessionId)
        }
      }
      return 'kept'
    }
    if (
      ask !== null &&
      (info !== listed.info || (info && info.exit !== null && info.treeCloseUnproven === true))
    ) {
      // Settled from here: its daemon drops the relay if a retried close can prove it by now.
      void providerRelayChannel(client)
        .close(placement.relayId)
        .catch(() => {})
    }
    forget()
    return 'gone'
  }
  // Its daemon start can't answer: only proven process exit ends the run. A daemon can lose its
  // endpoint and keep its agents, and a supervised agent may outlive its daemon for a grace.
  const proven = await processesProvenGone(
    record,
    ask === null
      ? null
      : {
          chatKey: record.sessionId,
          current: () => providerRelayRunAskAwaitsProof(record.sessionId, ask)
        },
    placement,
    waitMs,
    requireTreeCloseProof
  )
  if (proven !== 'unproven') {
    if (proven === 'daemon-and-agent-gone') {
      settleProviderRelay(placement.daemon.instance, placement.relayId)
    } else {
      // Only settle observation-only retention so spawn/delete ownership stays covered for census.
      settleOwnRetention()
    }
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

/** One process's start-time-only exit proof, shared by chats asking within 2 s. */
const PROCESS_PROOF_FRESH_MS = 2_000
const processProofs = new Map<string, { at: number; gone: Promise<boolean> }>()

function processProvenGone(key: string, identity: AgentSessionProcessIdentity): Promise<boolean> {
  const now = Date.now()
  const cached = processProofs.get(key)
  if (cached && now - cached.at < PROCESS_PROOF_FRESH_MS) {
    return cached.gone
  }
  const gone = provenGone(identity, false)
  processProofs.forEach(
    (old, k) => now - old.at >= PROCESS_PROOF_FRESH_MS && processProofs.delete(k)
  )
  processProofs.set(key, { at: now, gone })
  return gone
}

async function processesProvenGone(
  record: Pick<ProviderRelayRunRecord, 'lease' | 'ownerObservation'>,
  asker: Parameters<typeof agentProvenGone>[0],
  placement: Extract<AgentSessionRunPlacement, { kind: 'relayed' }>,
  deadlineMs: number,
  requireTreeCloseProof: boolean
): Promise<'daemon-and-agent-gone' | 'agent-gone' | 'unproven'> {
  const { daemon, agent } = placement
  // A live daemon normally decides alone; without subtree-proof requirements, proving a pooled
  // shared server gone by pid+start time (or a root-exited non-pooled agent gone) is enough.
  const daemonGone = await processProvenGone(`daemon:${daemon.instance}`, {
    hostId: agent.hostId,
    pid: daemon.pid,
    processStartTimeMs: Math.round(daemon.startedAtMs),
    spawnToken: ''
  })
  if (!daemonGone && placement.workload && !requireTreeCloseProof) {
    // Never probe spawnToken on a shared server: its env does not hold each chat's token.
    const key = `server:${agent.hostId}:${agent.pid}:${agent.processStartTimeMs ?? ''}`
    return (await processProvenGone(key, agent)) ? 'agent-gone' : 'unproven'
  }
  if (!daemonGone && (requireTreeCloseProof || !relayedPlacementRootExited(record, placement))) {
    return 'unproven'
  }
  return (await agentProvenGone(asker, agent, deadlineMs))
    ? daemonGone
      ? 'daemon-and-agent-gone'
      : 'agent-gone'
    : 'unproven'
}

/**
 * The host's answer for a chat about to start: its last run's liveness, asked fresh; a gone run the
 * host was holding settles before the gate returns. Without a host, `fallback` answers.
 */
let runGate:
  | ((chatKey: string, options?: ProviderRelayRunGateOptions) => Promise<ProviderRelayRunLiveness>)
  | null = null

export const installProviderRelayRunGate = (gate: typeof runGate): void => void (runGate = gate)
export const providerRelayRunGateInstalled = (): boolean => runGate !== null
export const providerRelayRunGate = async (
  chatKey: string,
  fallback: ProviderRelayRunLiveness,
  options?: ProviderRelayRunGateOptions
): Promise<ProviderRelayRunLiveness> =>
  runGate ? runGate(chatKey, options).catch(() => 'unknown' as const) : fallback
