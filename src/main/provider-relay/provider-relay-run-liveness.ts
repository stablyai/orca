export { unroutedProviderRelayRunLiveness } from './provider-relay-unrouted-run-liveness'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { AgentSessionDeathEvidence } from '../../shared/agent-session/lifecycle/leases/agent-session-death-evidence'
import type { AgentSessionProcessIdentity } from '../../shared/agent-session/lifecycle/agent-session-record'
import { providerRelayChannel, providerRelayChannelBound } from './provider-relay-channel'
import { hasAttachedProviderRelayId } from './provider-relay-attached-agents'
import { retainProviderRelayObservation, settleProviderRelay } from './provider-relay-ownership'
import {
  fenceOlderProviderRelayRunPlacements,
  forgetListedProviderRelayChat,
  keptProviderRelay,
  keptProviderRelayAttachable,
  keptProviderRelayOutstanding,
  lookupProviderRelayInstance,
  beginProviderRelayRunAsk,
  noteProviderRelayRunVerdict,
  providerRelayRunAskAwaitsProof,
  providerRelayRunAskCurrent,
  providerRelayRunAskProvenGone,
  placeKeptProviderRelay,
  providerRelayMayKeep,
  providerRelayAgentReattachable,
  type ProviderRelayRunGoneProof,
  type ProviderRelayRunUnknownRequirement
} from './provider-relay-launch-inventory'
import {
  providerRelayAttachedByOther,
  sharedProviderRelayPartEnded
} from './provider-relay-shared-agents'
import { providerRelayRoute } from './provider-relay-route'
import { providerRelayInstanceClient } from './provider-relay-instance-signals'
import { processesProvenGone } from './provider-relay-exit-probes'
import { settleEndedProviderRelayTree } from './provider-relay-ended-tree-proof'
import { currentPlacement } from './provider-relay-placed-records'
import { noteKeptProviderRelayUnderNewerOrca } from './provider-relay-kept-rebind'
import { isNewerDaemonRelayClient } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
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

export type ProviderRelayRunGateOptions = {
  /** Require daemon/app subtree-close proof before treating an exited relay as gone (e.g. chat delete). */
  requireTreeCloseProof?: boolean
}

type DecideOutcome = {
  verdict: ProviderRelayRunLiveness
  goneProof?: ProviderRelayRunGoneProof
  unknownReq?: ProviderRelayRunUnknownRequirement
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
    return (await decide(record, waitMs, fresh, null, requireTreeCloseProof)).verdict
  }
  const ask = beginProviderRelayRunAsk(record.sessionId)
  let outcome: DecideOutcome | null = null
  try {
    outcome = await decide(record, waitMs, fresh, ask, requireTreeCloseProof)
    return outcome.verdict
  } finally {
    const { verdict = null, goneProof, unknownReq } = outcome ?? {}
    if (noteProviderRelayRunVerdict(record.sessionId, ask, verdict, goneProof, unknownReq)) {
      forgetListedProviderRelayChat(record.sessionId)
    }
  }
}

async function decide(
  record: ProviderRelayRunRecord,
  waitMs: number,
  fresh: boolean,
  /** The ask's number; null observes only. */
  ask: number | null,
  requireTreeCloseProof: boolean
): Promise<DecideOutcome> {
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
    return { verdict: 'gone' }
  }
  const settleOwnRetention = retainProviderRelayObservation(
    placement.daemon.instance,
    placement.relayId,
    requireTreeCloseProof
  )
  const client = await providerRelayInstanceClient(route.all, placement.daemon.instance, waitMs)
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
      return { verdict: 'kept' }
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
    return {
      verdict: 'gone',
      goneProof: {
        instance: placement.daemon.instance,
        relayId: placement.relayId,
        fresh: listed.fresh,
        treeCloseProven: info === null || info.treeCloseUnproven !== true,
        retention: listed.info === null && listed.sameStart ? 'observation' : 'none'
      }
    }
  }
  const req: ProviderRelayRunUnknownRequirement = {
    instance: placement.daemon.instance,
    relayId: placement.relayId,
    requireTreeCloseProof,
    requireFresh: fresh
  }
  const adopt = (): DecideOutcome | null =>
    adoptConcurrentGone(record.sessionId, ask, req, settleOwnRetention, forget)
  const alreadyGone = adopt()
  if (alreadyGone) {
    return alreadyGone
  }
  // Terminal case: its start can't answer, and this app's own kept row for the same relay under
  // that same unreachable start already records the root's exit with the tree's close proven.
  // The start saw the exit and the close before it died, so the recorded exit converges the run
  // instead of holding it at 'unknown' where a process proof may never complete (no start-time
  // table, a reused pid, a probe past its deadline). A root exit whose close left the tree
  // unproven is not such evidence: it falls through to the process proof below instead of
  // forgetting a possibly-live subtree.
  if (client === null && keptSnapshotRecordsExit(record, placement)) {
    settleProviderRelay(placement.daemon.instance, placement.relayId)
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
  if (
    proven !== 'unproven' &&
    (ask === null || providerRelayRunAskAwaitsProof(record.sessionId, ask))
  ) {
    const allGone = proven === 'daemon-and-agent-gone'
    if (allGone) {
      settleProviderRelay(placement.daemon.instance, placement.relayId)
    } else {
      // Only settle observation-only retention so spawn/delete ownership stays covered for census.
      settleOwnRetention()
    }
    forget()
    return {
      verdict: 'gone',
      goneProof: {
        instance: placement.daemon.instance,
        relayId: placement.relayId,
        fresh: true,
        treeCloseProven: allGone,
        retention: allGone ? 'all' : 'observation'
      }
    }
  }
  const concurrentlyGone = adopt()
  if (concurrentlyGone) {
    return concurrentlyGone
  }
  if (ask !== null && providerRelayRunAskCurrent(record.sessionId, ask)) {
    // Its refusal says why: a newer Orca's daemon this app can't connect to needs an update.
    noteKeptProviderRelayUnderNewerOrca(
      record.sessionId,
      route.heldByNewerOrca?.(placement.daemon.instance) === true
    )
  }
  return { verdict: 'unknown', unknownReq: req }
}

/**
 * The app's kept row for this run's relay names the same relay under the now-unreachable start
 * and its snapshot already records the agent root's exit: that start saw the exit before it
 * died. A root exit whose close left the descendant tree unproven (treeCloseUnproven) is not
 * terminal evidence: the subtree may still be live under an unreachable start, so such a
 * snapshot never settles here — only both processes independently proven gone does.
 */
function keptSnapshotRecordsExit(
  record: ProviderRelayRunRecord,
  placement: Extract<AgentSessionRunPlacement, { kind: 'relayed' }>
): boolean {
  const kept = keptProviderRelay(record.sessionId)
  return (
    kept !== undefined &&
    kept.daemonInstance === placement.daemon.instance &&
    kept.info.relayId === placement.relayId &&
    kept.info.exit !== null &&
    kept.info.treeCloseUnproven !== true
  )
}

function adoptConcurrentGone(
  chatKey: string,
  ask: number | null,
  req: ProviderRelayRunUnknownRequirement,
  settleOwnRetention: () => void,
  forget: () => void
): DecideOutcome | null {
  if (ask === null) {
    return null
  }
  const prior = providerRelayRunAskProvenGone(
    chatKey,
    ask,
    req.instance,
    req.relayId,
    req.requireTreeCloseProof,
    req.requireFresh
  )
  if (!prior) {
    return null
  }
  if (prior.retention === 'all') {
    settleProviderRelay(req.instance, req.relayId)
  } else if (prior.retention === 'observation') {
    settleOwnRetention()
  }
  forget()
  return { verdict: 'gone', goneProof: prior }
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
