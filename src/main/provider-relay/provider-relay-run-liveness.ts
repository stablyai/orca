import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type {
  AgentSessionRunDaemon,
  AgentSessionRunPlacement
} from '../../shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentSessionProcessIdentity } from '../../shared/agent-session/lifecycle/agent-session-record'
import { providerRelayChannel, providerRelayChannelBound } from './provider-relay-channel'
import { hasAttachedProviderRelayId } from './provider-relay-attached-agents'
import { retainProviderRelay, settleProviderRelay } from './provider-relay-ownership'
import {
  fenceOlderProviderRelayRunPlacements,
  forgetListedProviderRelayChat,
  keptProviderRelayAttachable,
  keptProviderRelayOutstanding,
  keptProviderRelayUnread,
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
import {
  chatListsNoOtherWriter,
  endedAgentGroupProvenGone,
  type ProviderRelayProvenEnd
} from './provider-relay-ended-agent-proof'
import { providerRelayAgentEndsWithGroup } from './provider-relay-agent-capabilities'
import { providerRelayRunAskUnfenced } from './provider-relay-run-verdicts'
import { currentPlacement } from './provider-relay-placed-records'
import { noteKeptProviderRelayUnderNewerOrca } from './provider-relay-kept-rebind'
import {
  isNewerDaemonRelayClient,
  newerDaemonRelayClientInstance
} from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { providerRelayRequirementsMet } from '../daemon/protocol/daemon-provider-relay-protocol'
import { PROTOCOL_VERSION } from '../daemon/protocol/daemon-protocol-version'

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

/**
 * `restart`: the ask starts the chat's next agent, or predicts whether one may start. Only such an
 * ask takes an ended agent's proven-gone process group for the run's end; every other caller (a
 * deletion, a cleanup, a rewind) waits for the daemon's word that the whole tree closed.
 */
export type ProviderRelayRunPurpose = {
  restart?: boolean
  /** The start runs in this app, outside the daemon: no proof admits it. */
  appBound?: boolean
  /**
   * Told when the ask answers `gone` beside a run a start was admitted on proof for (now, or
   * earlier by the record's `restartByProof`). The caller's start then spawns only under that
   * daemon start, asked once more at dispatch (`provenRestartAdmitted`).
   */
  endedByProof?: (run: ProviderRelayProvenEnd) => void
}

const DEFAULT_WAIT_MS = 3_000
const CONNECT_WAIT_MS = 1_000

/** A cheap absence check; token/start-time identity stays with the full exit proof. */
function agentPidAbsent(identity: Pick<AgentSessionProcessIdentity, 'pid'>): boolean {
  try {
    process.kill(identity.pid, 0)
    return false
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH'
  }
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
  options: { waitMs?: number; fresh?: boolean; observe?: boolean } & ProviderRelayRunPurpose = {}
): Promise<ProviderRelayRunLiveness> {
  const waitMs = options.waitMs ?? DEFAULT_WAIT_MS
  const fresh = options.fresh === true
  if (options.observe === true) {
    return decide(record, waitMs, fresh, null, options)
  }
  const ask = beginProviderRelayRunAsk(record.sessionId)
  let verdict: ProviderRelayRunLiveness | null = null
  try {
    verdict = await decide(record, waitMs, fresh, ask, options)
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
  purpose: ProviderRelayRunPurpose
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
  retainProviderRelay(placement.daemon.instance, placement.relayId)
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
    const { info, reportsOutputEnded } = listed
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
      // Its daemon start saw the agent exit but can't prove the agent's descendants closed, and no
      // later close can: for a restart, the run is over once the agent's own process group is
      // proven gone.
      if (
        purpose.restart === true &&
        purpose.appBound !== true &&
        info.exit !== null &&
        info.treeCloseUnproven === true &&
        !info.attached &&
        usable &&
        !isNewerDaemonRelayClient(client) &&
        info.pid === placement.agent.pid &&
        providerRelayAgentEndsWithGroup(info.agent) &&
        !keptProviderRelayAttachable(info, reportsOutputEnded)
      ) {
        // A close, a deletion or a new run fenced the ask off while this read: its answer is about
        // a run that is no longer the chat's, so it admits no start and changes nothing.
        const fenced = (): boolean =>
          ask !== null && !providerRelayRunAskUnfenced(record.sessionId, ask)
        const from = asker(record.sessionId, ask)
        const proven = await endedAgentGroupProvenGone(from, client, placement, waitMs)
        if (fenced()) {
          return 'unknown'
        }
        const alone =
          proven && (await chatListsNoOtherWriter(client, record.sessionId, placement, waitMs))
        if (fenced()) {
          return 'unknown'
        }
        if (alone) {
          if (fresh && ask !== null && providerRelayRunAskCurrent(record.sessionId, ask)) {
            // A start's ask retries the close once, so its daemon can still drop the relay;
            // nothing waits on it.
            void providerRelayChannel(client)
              .close(placement.relayId)
              .catch(() => {})
          }
          purpose.endedByProof?.(placement)
          forget()
          return 'gone'
        }
      }
      if (ask !== null && providerRelayRunAskCurrent(record.sessionId, ask)) {
        noteKeptProviderRelayUnderNewerOrca(record.sessionId, !usable)
      }
      const locallyBound =
        providerRelayChannelBound(client, info.relayId) ||
        hasAttachedProviderRelayId(info.chatKey, info.relayId)
      const heldByOther =
        providerRelayAttachedByOther(info, locallyBound) &&
        keptProviderRelayAttachable(info, reportsOutputEnded)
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
      // A daemon can still list a relay after its agent died. A proven-absent agent PID outranks
      // that kept entry when no output or close tree would be lost.
      if (
        ask !== null &&
        info.exit === null &&
        info.treeCloseUnproven !== true &&
        info.pendingCount === 0 &&
        !keptProviderRelayUnread(info) &&
        info.pid !== null &&
        info.pid === placement.agent.pid &&
        agentPidAbsent(placement.agent)
      ) {
        settleProviderRelay(placement.daemon.instance, placement.relayId)
        forget()
        return 'gone'
      }
      return 'kept'
    }
    // Its daemon start says the run is over. Where a start was admitted beside it on proof, that
    // start's agent may be registered there with no run committed: no other starts while it may write.
    if (purpose.restart === true && placement.restartByProof === true) {
      const alone = await chatListsNoOtherWriter(client, record.sessionId, placement, waitMs)
      if (ask !== null && !providerRelayRunAskUnfenced(record.sessionId, ask)) {
        return 'unknown'
      }
      if (!alone) {
        // Nothing here is this app's to attach. An unanswered listing can be retried.
        forget()
        return alone === null ? 'unknown' : 'kept'
      }
      if (client.protocolVersion === PROTOCOL_VERSION) {
        purpose.endedByProof?.(placement)
      }
    }
    forget()
    return 'gone'
  }
  // Its daemon start can't answer: only both processes proven gone end the run. A daemon can lose
  // its endpoint and keep its agents, and a supervised agent may outlive its daemon for a grace.
  if (await processesProvenGone(asker(record.sessionId, ask), placement, waitMs)) {
    settleProviderRelay(placement.daemon.instance, placement.relayId)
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

/** Who waits on an agent's exit proof: the ask while it is still undecided; null observes only. */
function asker(chatKey: string, ask: number | null): Parameters<typeof agentProvenGone>[0] {
  return ask === null
    ? null
    : { chatKey, current: () => providerRelayRunAskAwaitsProof(chatKey, ask) }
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
  const cached = daemonProofs.get(daemon.instance)
  if (cached && Date.now() - cached.at < DAEMON_PROOF_FRESH_MS) {
    return cached.gone
  }
  const gone = provenGone(
    { hostId, pid: daemon.pid, processStartTimeMs: Math.round(daemon.startedAtMs), spawnToken: '' },
    false
  )
  for (const [key, old] of daemonProofs) {
    if (Date.now() - old.at >= DAEMON_PROOF_FRESH_MS) {
      daemonProofs.delete(key)
    }
  }
  daemonProofs.set(daemon.instance, { at: Date.now(), gone })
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
let runGate:
  | ((chatKey: string, purpose?: ProviderRelayRunPurpose) => Promise<ProviderRelayRunLiveness>)
  | null = null

export function installProviderRelayRunGate(gate: typeof runGate): void {
  runGate = gate
}

export async function providerRelayRunGate(
  chatKey: string,
  fallback: ProviderRelayRunLiveness,
  purpose?: ProviderRelayRunPurpose
): Promise<ProviderRelayRunLiveness> {
  return runGate ? runGate(chatKey, purpose).catch(() => 'unknown' as const) : fallback
}
