import type { OrchestrationDbConnection } from '../../db/orchestration-db'
import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import { orchestrationReader } from '../../db/reader-worker/orchestration-reader-client'
import {
  agentUsageProvider,
  chatProvider,
  chatProviderSessionId,
  collectAgentWindowUsage,
  unavailableAgentUsage,
  type AgentUsageClients
} from '../../../../usage/agent-window/agent-window-usage'
import { WINDOW_TAIL_MS } from '../../../../usage/agent-window/agent-window-usage-core'
import {
  SESSION_METER_TAIL_MS,
  settledScanFloor,
  type WorkerDispatchAwaitingUsage
} from './worker-dispatch-usage-summary'
import { writeWorkerDispatchUsage } from './worker-dispatch-usage-write'

/** Bounds one pass, so a first read after many settled workers stays quick; the rest wait for the next. */
const DISPATCHES_PER_PASS = 20
/** How long a Dispatch whose usage read failed stays eligible before it is recorded as unknown. */
const RETRY_FOR_MS = 24 * 60 * 60_000
/** A failed read waits this long before its Dispatch is read again; later passes take older ones. */
const RETRY_COOL_DOWN_MS = 10 * 60_000
const MAX_COOLING = 1_000
const coolingUntil = new Map<string, number>()

function coolingDispatches(now: number): string[] {
  for (const [id, until] of coolingUntil) {
    if (until <= now) {
      coolingUntil.delete(id)
    }
  }
  return [...coolingUntil.keys()]
}

/** How long until the soonest failed read may be retried; null when none is cooling down. */
export function nextWorkerUsageRetryIn(now = Date.now()): number | null {
  coolingDispatches(now)
  let soonest: number | null = null
  for (const until of coolingUntil.values()) {
    soonest = soonest === null ? until : Math.min(soonest, until)
  }
  return soonest === null ? null : soonest - now
}

function coolDown(dispatchId: string, now: number): void {
  coolingUntil.set(dispatchId, now + RETRY_COOL_DOWN_MS)
  if (coolingUntil.size > MAX_COOLING) {
    const oldest = coolingUntil.keys().next().value
    if (oldest !== undefined) {
      coolingUntil.delete(oldest)
    }
  }
}

/** Claude's and Codex's usage stores total a whole provider session, so a session shared with
 *  another Dispatch would count that Dispatch's turns too. */
export function sharedSessionUsage(
  provider: 'claude' | 'codex'
): ReturnType<typeof unavailableAgentUsage> {
  return unavailableAgentUsage(
    Date.now(),
    provider,
    'ambiguous_session',
    "Another Dispatch shared this worker's session, and its usage is only known per session."
  )
}

/** Asks the paired server a worker ran on for its usage over the Dispatch's window. */
export type FederatedWorkerUsageRead = (
  environmentId: string,
  request: {
    dispatchId: string
    agent: string
    startedAt: number | null
    completedAt: number | null
    /** When the next Dispatch to the same worker started; the server's window stops before it. */
    nextStartedAt: number | null
  }
) => Promise<AutomationRunUsage>

/** Whether both ends of a chat Dispatch's own turns are known: its start, and that of a later
 *  Dispatch sent to the chat before this one's window closed. */
function chatWindowKnown(dispatch: WorkerDispatchAwaitingUsage): boolean {
  return (
    dispatch.turnStartedAt !== null &&
    (!dispatch.nextTurnUnknown ||
      dispatch.nextStartedAt === null ||
      (dispatch.completedAt !== null &&
        dispatch.nextStartedAt > dispatch.completedAt + WINDOW_TAIL_MS))
  )
}

function collect(
  dispatch: WorkerDispatchAwaitingUsage,
  clients: AgentUsageClients,
  readFederated: FederatedWorkerUsageRead | null
): ReturnType<typeof collectAgentWindowUsage> {
  // A chat worker's own record names its agent even when the start did not.
  const agent = dispatch.agent ?? chatProvider(dispatch.orcaSessionId)
  const provider = agentUsageProvider(agent)
  const continuedSoon =
    dispatch.nextStartedAt !== null &&
    dispatch.completedAt !== null &&
    dispatch.nextStartedAt <= dispatch.completedAt + SESSION_METER_TAIL_MS
  const sharedProvider =
    (provider === 'claude' || provider === 'codex') && (dispatch.resumed || continuedSoon)
      ? provider
      : null
  if (agent && dispatch.environmentId && readFederated) {
    return sharedProvider
      ? Promise.resolve(sharedSessionUsage(sharedProvider))
      : readFederated(dispatch.environmentId, {
          dispatchId: dispatch.id,
          agent,
          startedAt: dispatch.startedAt,
          completedAt: dispatch.completedAt,
          nextStartedAt: dispatch.nextStartedAt
        })
  }
  if (!agent || !dispatch.local) {
    return Promise.resolve(
      unavailableAgentUsage(
        Date.now(),
        provider,
        'remote_usage_unavailable',
        agent ? 'This worker ran on a remote host.' : 'This Dispatch has no local worker.'
      )
    )
  }
  // A worktree-only match would credit it with another session in the same worktree.
  if (!dispatch.bound) {
    return Promise.resolve(
      unavailableAgentUsage(
        Date.now(),
        provider,
        'no_matching_session',
        'This worker never started an agent.'
      )
    )
  }
  if (sharedProvider) {
    return Promise.resolve(sharedSessionUsage(sharedProvider))
  }
  const perResponse =
    dispatch.orcaSessionId !== null && (provider === 'grok' || provider === 'antigravity')
  if (perResponse && !chatWindowKnown(dispatch)) {
    return Promise.resolve(
      unavailableAgentUsage(
        Date.now(),
        provider,
        'ambiguous_session',
        "Orca doesn't know when this Dispatch's own turn began, so other turns could be counted."
      )
    )
  }
  return collectAgentWindowUsage(
    agent,
    {
      worktreeId: dispatch.worktreeId,
      terminalSessionId: null,
      providerSessionId: chatProviderSessionId(dispatch.orcaSessionId, provider),
      startedAt: perResponse ? dispatch.turnStartedAt : dispatch.startedAt,
      turnStartedAt: dispatch.turnStartedAt,
      completedAt: dispatch.completedAt,
      scanStartedAfter: settledScanFloor(dispatch.completedAt),
      chatSessionId: dispatch.orcaSessionId,
      nextStartedAt: perResponse ? dispatch.nextTurnStartedAt : dispatch.nextStartedAt
    },
    clients
  )
}

let pass: Promise<boolean> | null = null

/** Records usage on settled worker Dispatches that have none; one pass at a time per process.
 *  Resolves true when more are waiting for a later pass, still settling, or cooling down. */
export function recordSettledWorkerUsage(
  connection: OrchestrationDbConnection,
  clients: AgentUsageClients | null,
  now = Date.now(),
  readFederated: FederatedWorkerUsageRead | null = null
): Promise<boolean> {
  // Before the usage stores start, a pass would record every Dispatch as unavailable for good, so
  // nothing is written and the client is asked to come back.
  if (!clients) {
    return Promise.resolve(true)
  }
  pass ??= (async () => {
    try {
      const { dispatches: awaiting, settling } = await orchestrationReader().read(
        connection,
        'workerDispatchesAwaitingUsage',
        { now, limit: DISPATCHES_PER_PASS, skip: coolingDispatches(now) }
      )
      for (const dispatch of awaiting) {
        const usage = await collect(dispatch, clients, readFederated)
        // A failed read is retried by a later pass while the store may still have the session.
        if (
          usage.unavailableReason === 'scan_failed' &&
          now - (dispatch.completedAt ?? 0) < RETRY_FOR_MS
        ) {
          coolDown(dispatch.id, now)
          continue
        }
        const record = {
          agent: dispatch.agent ?? chatProvider(dispatch.orcaSessionId),
          resumed: dispatch.resumed
        }
        // A follow-up admitted while this one was read would share its session: checked in the write.
        const provider = usage.provider
        writeWorkerDispatchUsage(
          connection,
          dispatch.id,
          { ...record, usage },
          usage.status === 'known' && (provider === 'claude' || provider === 'codex')
            ? { ...record, usage: sharedSessionUsage(provider) }
            : null
        )
      }
      return (
        settling ||
        awaiting.length === DISPATCHES_PER_PASS ||
        coolingDispatches(Date.now()).length > 0
      )
    } finally {
      pass = null
    }
  })()
  return pass
}
