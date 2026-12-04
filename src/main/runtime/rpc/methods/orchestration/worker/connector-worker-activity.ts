// The bounded read behind a connector conversation's working state: only its workers that may still
// run, read off the runtime's thread, then projected with the runtime's liveness evidence.
import {
  sessionWorkerIsRunning,
  type OrchestrationSessionWorker
} from '../../../../../../shared/orchestration-session-workers'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../../shared/agent-status/contracts/agent-status-freshness'
import { latestLiveAgentStatusRowsByPaneKey } from '../../../../../../shared/agent-status/live-agent-status-rows'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { mintAgentStatusFleetEvidence } from '../../../../../ipc/agent-hooks/agent-status-ipc-boundary'
import { prefetchedSessionParties } from '../../../../orchestration/addressing/session-party-reader'
import {
  createLineageRunningSessionResolver,
  readAgentSessionRecordStore
} from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { ConnectorWorkerCandidate } from '../../../../orchestration/db/connector-workers/connector-worker-candidates'
import {
  ORCHESTRATION_FLEET_PAGE_MAX,
  type FleetDurableWorker
} from '../../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import { fleetWorkerIdentity } from '../../../../../../shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import { isRecentPresentationDispatch } from '../../../../orchestration/db/dispatch-context/dispatch-presentation'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { projectWorkerAttentionInput } from '../../../../orchestration/db/worker-terminal/worker-terminal-attention-query'
import { chatAssigneeSessionId } from '../../../../orchestration/workers/lifecycle/chat-assignee'
import { resolveStructuredWorkerIdentity } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { resolveStructuredWorkerForDispatch } from '../structured-workers/orchestration-structured-worker-lifecycle'
import { ensureSessionWorkerRecords } from './observation/session-worker-observation'
import {
  hasPendingQuestion,
  projectDispatchFleet,
  sessionWorkerActivity,
  withStructuredLiveness,
  type SessionWorkersRuntime
} from './session-workers-method'
import { sessionWorkerState } from './session-worker-state'

export type SessionWorkerActivityFacts = Pick<
  OrchestrationSessionWorker,
  'state' | 'activity' | 'pendingQuestion'
> & {
  remoteHostId?: string | null
  needsRemotePoll?: boolean
  paneKey?: string | null
  ptyId?: string | null
  chatSessionId?: string | null
  statusExpiresAt?: number | null
}

export type ConnectorWorkerActivityRuntime = SessionWorkersRuntime &
  Pick<
    OrcaRuntimeService,
    | 'readAgentStatusOfPanes'
    | 'readObservedAgentStatusPaneIdentityFn'
    | 'getAgentStatusTerminalHandleForPaneKey'
    | 'getTerminalProcessIncarnation'
    | 'getTerminalPtyIdForHandle'
    | 'getTerminalPaneKey'
    | 'getPtyLivenessVerdict'
    | 'resolveTerminalPane'
  >

/**
 * The connector-started workers of each of these chats that may still run, by chat: their database
 * reads all run on the orchestration reader thread in one pass, and only those workers are projected
 * here, with the runtime's liveness evidence.
 */
export async function readConnectorWorkerActivity(
  runtime: ConnectorWorkerActivityRuntime,
  sessionIds: readonly string[]
): Promise<Map<string, SessionWorkerActivityFacts[]>> {
  const bySession = new Map<string, SessionWorkerActivityFacts[]>(
    sessionIds.map((sessionId) => [sessionId, []])
  )
  const db = runtime.getOrchestrationDb()
  const { candidates, federated, chatParties } = await orchestrationReader().read(
    db,
    'connectorWorkerCandidates',
    {
      sessionIds,
      now: Date.now()
    }
  )
  if (candidates.length === 0) {
    return bySession
  }
  const now = Date.now()
  await ensureSessionWorkerRecords(
    runtime,
    candidates.map(({ row }) => row)
  )
  const resolveLineage = createLineageRunningSessionResolver(readAgentSessionRecordStore())
  const targets = new Map<string, { chat: string | null; pane: string | null }>()
  const panes = new Set<string>()
  for (const { row } of candidates) {
    const handle = row.agentTerminalHandle
    const base = workerChatSessionId(db, row.dispatchId, handle)
    const current = base ? resolveLineage(base) : null
    const chat = current?.kind === 'here' ? current.sessionId : base
    const pane = row.paneKey ?? (handle && !chat ? runtime.getTerminalPaneKey(handle) : null)
    targets.set(row.dispatchId, { chat, pane })
    if (pane) {
      panes.add(pane)
    }
    if (chat) {
      panes.add(chatPaneKey(chat))
    }
  }
  const evidence = readScopedFleetEvidence(runtime, db, panes, now)
  const parties = prefetchedSessionParties(db, chatParties)
  const sessionOf = new Map(
    candidates.map((candidate) => [candidate.row.dispatchId, candidate.sessionId])
  )
  // Projected in as few passes as keep each conversation's status owners its own (see packConversations),
  // one after another: a later pass then finds a paired host that missed its deadline marked overdue
  // instead of queueing behind its unanswered read.
  const projections: Awaited<ReturnType<typeof projectDispatchFleet>>[] = []
  for (const group of packConversations(candidates)) {
    const ids = new Set(group.map((candidate) => candidate.row.dispatchId))
    projections.push(
      await projectDispatchFleet(
        runtime,
        group.map((candidate) => candidate.row),
        new Map(
          group.map((candidate) => [
            candidate.row.dispatchId,
            projectWorkerAttentionInput(candidate.attention, now)
          ])
        ),
        now,
        { federatedRows: federated.filter((row) => ids.has(row.dispatch_id)), evidence, parties }
      )
    )
  }
  const federatedIds = new Set(federated.map((row) => row.dispatch_id))
  for (const { fleet, chatStatusRows } of projections) {
    for (const projected of fleet.workers) {
      const durable = fleet.durable.get(projected.dispatchId)
      const facts = bySession.get(sessionOf.get(projected.dispatchId) ?? '')
      if (!durable || !facts) {
        continue
      }
      const worker = await withStructuredLiveness(runtime, db, projected, durable)
      const isFederated = federatedIds.has(projected.dispatchId)
      const target = isFederated ? undefined : targets.get(worker.dispatchId)
      const chatSessionId = target?.chat
      const paneKey = chatSessionId ? null : target?.pane
      const ptyId = !isFederated && !chatSessionId ? resolveWorkerPtyId(runtime, durable) : null
      const pty = ptyId ? runtime.getPtyLivenessVerdict(ptyId) : null
      const observedState = sessionWorkerState(worker, durable)
      const state =
        sessionWorkerIsRunning({ state: observedState }) && pty?.status === 'unverifiable'
          ? 'unverifiable'
          : sessionWorkerIsRunning({ state: observedState }) &&
              pty?.status === 'exited' &&
              pty.incarnationId === durable.resource?.processIncarnation &&
              pty.incarnationId
            ? 'stopped'
            : observedState
      const statusExpiresAt =
        sessionWorkerIsRunning({ state }) &&
        !isFederated &&
        !chatSessionId &&
        worker.evidence.liveStatus === 'fresh' &&
        worker.evidence.lastObservedAt !== null
          ? worker.evidence.lastObservedAt + AGENT_STATUS_STALE_AFTER_MS + 1
          : null
      facts.push({
        state,
        activity:
          state === 'working'
            ? sessionWorkerActivity(
                worker,
                worker.liveness.verdict === 'live' && worker.stage.activity === 'unknown'
                  ? (chatSessionId ?? null)
                  : null,
                chatStatusRows
              )
            : 'unknown',
        pendingQuestion: hasPendingQuestion(worker),
        remoteHostId: isFederated && worker.host.kind === 'remote' ? worker.host.id : null,
        needsRemotePoll: isFederated,
        paneKey,
        ptyId,
        chatSessionId,
        statusExpiresAt
      })
    }
  }
  return bySession
}

function resolveWorkerPtyId(
  runtime: ConnectorWorkerActivityRuntime,
  durable: FleetDurableWorker
): string | null {
  try {
    const byHandle = durable.agentTerminalHandle
      ? runtime.getTerminalPtyIdForHandle(durable.agentTerminalHandle)
      : null
    return byHandle ?? (durable.paneKey ? runtime.resolveTerminalPane(durable.paneKey).ptyId : null)
  } catch {
    return null
  }
}

function readScopedFleetEvidence(
  runtime: ConnectorWorkerActivityRuntime,
  db: OrchestrationDb,
  paneKeys: ReadonlySet<string>,
  now: number
) {
  const rows = runtime.readAgentStatusOfPanes([...paneKeys])
  const bindings = {
    getAgentStatusTerminalHandleForPaneKey: (pane: string) =>
      runtime.getAgentStatusTerminalHandleForPaneKey(pane),
    getTerminalProcessIncarnation: (handle: string) =>
      runtime.getTerminalProcessIncarnation(handle),
    getAgentStatusOrchestrationContextForPaneKey: (pane: string) => {
      const handle = runtime.getAgentStatusTerminalHandleForPaneKey(pane)
      if (!handle) {
        return undefined
      }
      const recent = db.getLatestDispatchForTerminal(handle)
      const dispatch =
        db.getActiveDispatchForTerminal(handle, pane) ??
        (recent && isRecentPresentationDispatch(recent, now) ? recent : undefined)
      return dispatch ? { dispatchId: dispatch.id, taskId: dispatch.task_id } : undefined
    }
  }
  return {
    statuses: rows.map((row) =>
      mintAgentStatusFleetEvidence(
        row,
        bindings,
        runtime.readObservedAgentStatusPaneIdentityFn(row.paneKey)
      )
    ),
    chatStatusRows: latestLiveAgentStatusRowsByPaneKey(rows)
  }
}

function workerChatSessionId(
  db: OrchestrationDb,
  dispatchId: string,
  handle: string | null
): string | null {
  if (!handle) {
    return resolveStructuredWorkerForDispatch(db, dispatchId)?.sessionId ?? null
  }
  return resolveStructuredWorkerIdentity(handle, db)?.sessionId ?? chatAssigneeSessionId(handle)
}

/**
 * Conversations packed into projections no two of which share a pane or terminal handle across
 * conversations. A pane-bound status counts only when one projected worker owns its pane and handle,
 * so a projection holding one conversation's workers judges owners exactly as reading it alone did;
 * conversations that share none (the usual case) all fit one projection.
 */
function packConversations(
  candidates: readonly ConnectorWorkerCandidate[]
): ConnectorWorkerCandidate[][] {
  const bySession = new Map<string, ConnectorWorkerCandidate[]>()
  for (const candidate of candidates) {
    const group = bySession.get(candidate.sessionId) ?? []
    group.push(candidate)
    bySession.set(candidate.sessionId, group)
  }
  const packs: { owners: Map<string, string>; candidates: ConnectorWorkerCandidate[] }[] = []
  for (const [sessionId, group] of bySession) {
    const keys = group.flatMap(({ row }) => identityKeys(row))
    // One fleet page per pack, so no conversation's workers straddle a page's owner index.
    let pack = packs.find(
      (candidate) =>
        candidate.candidates.length + group.length <= ORCHESTRATION_FLEET_PAGE_MAX &&
        keys.every((key) => (candidate.owners.get(key) ?? sessionId) === sessionId)
    )
    if (!pack) {
      pack = { owners: new Map(), candidates: [] }
      packs.push(pack)
    }
    for (const key of keys) {
      pack.owners.set(key, sessionId)
    }
    pack.candidates.push(...group)
  }
  return packs.map((pack) => pack.candidates)
}

function identityKeys(row: ConnectorWorkerCandidate['row']): string[] {
  const identity = fleetWorkerIdentity(row)
  if (identity.kind === 'unidentifiable') {
    return []
  }
  const handle = `handle:${identity.terminalHandle}`
  return identity.kind === 'pane_and_terminal' ? [handle, `pane:${identity.paneKey}`] : [handle]
}
