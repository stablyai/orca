import type {
  FleetDurableWorker,
  OrchestrationFleetWorker
} from '../../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import {
  workerResultSummary,
  type OrchestrationSessionWorker,
  type OrchestrationSessionWorkerActivity
} from '../../../../../../shared/orchestration-session-workers'
import type { AgentStatusIpcPayload } from '../../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { isStructuredWorkerHandle } from '../../../../../../shared/orchestration/workers/structured-worker-handle'
import { workerTaskTitle } from '../../../../orchestration/workers/identity/worker-identity'
import { chatAssigneeSessionId } from '../../../../orchestration/workers/lifecycle/chat-assignee'
import { exposeUtcTimestamp } from '../../../../orchestration/db/utc-timestamp'
import { structuredWorkerSession } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import {
  sessionIdFromStructuredWorkerIncarnation,
  structuredWorkerIdentities
} from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import {
  createLineageRunningSessionResolver,
  readAgentSessionRecordStore
} from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { BatchedDispatchWorkerRows } from '../../../../orchestration/db/dispatch-context/batch-worker-lineage'
import {
  dispatchWorkerResult,
  ownsTurnFailure
} from '../../../../orchestration/db/dispatch-context/dispatch-worker-result'
import { isRemoteDispatchTerminal } from '../../../../orchestration/db/remote-owned/remote-dispatch-records'
import type { RemoteDispatchListingRow } from '../../../../orchestration/db/remote-owned/remote-dispatch-listing'
import { sessionWorkerBackgroundWait } from './session-worker-background-wait'
import { sessionWorkerState } from './session-worker-state'

export { workerResultSummary }

/** The worker asked its coordinator, or awaits its decision. */
export function hasPendingQuestion(worker: OrchestrationFleetWorker): boolean {
  return worker.attention.categories.some(
    (category) => category === 'input' || category === 'approval'
  )
}

/** The agent the start asked for; a failed or restored start never published a provider. */
function requestedAgent(startOptions: string | null | undefined): string | null {
  try {
    const parsed: unknown = startOptions ? JSON.parse(startOptions) : null
    return typeof parsed === 'object' &&
      parsed !== null &&
      'agent' in parsed &&
      typeof parsed.agent === 'string'
      ? parsed.agent
      : null
  } catch {
    return null
  }
}

export function projectSessionWorker(
  batch: BatchedDispatchWorkerRows,
  resourcesByHandle: BatchedDispatchWorkerRows['resourcesByHandle'],
  worker: OrchestrationFleetWorker,
  durable: FleetDurableWorker,
  chatStatusRows: ReadonlyMap<string, AgentStatusIpcPayload>
): OrchestrationSessionWorker {
  const dispatch = batch.dispatches.get(worker.dispatchId)
  const workerDispatch = batch.workerDispatches.get(worker.dispatchId)
  const task = batch.tasks.get(worker.taskId)
  const rawHandle = workerDispatch?.agent_terminal_handle ?? dispatch?.assignee_handle
  const resource = rawHandle ? resourcesByHandle.get(rawHandle) : undefined
  const structured =
    rawHandle && isStructuredWorkerHandle(rawHandle)
      ? (structuredWorkerIdentities.get(rawHandle) ??
        (resource ? structuredWorkerIdentities.rehydrate(resource) : null))
      : null
  const running = structured ? structuredWorkerSession(structured) : null
  const provider = running?.kind === 'here' ? running.record.provider : structured?.agent
  const state = sessionWorkerState(worker, durable)
  const summary = batch.taskSummaries
    ? batch.taskSummaries.has(worker.taskId)
      ? (batch.taskSummaries.get(worker.taskId) ?? null)
      : ownsTurnFailure(dispatch?.last_failure) && dispatch?.last_failure
        ? workerResultSummary(dispatch.last_failure)
        : null
    : (() => {
        const result = dispatchWorkerResult(task?.result, dispatch?.last_failure)
        return result ? workerResultSummary(result) : null
      })()
  const settledAt =
    state === 'working' || state === 'unverifiable'
      ? null
      : (epochMs(dispatch?.completed_at ?? null) ?? null)
  const chatSessionId = structured?.sessionId ?? chatAssigneeSessionId(durable.agentTerminalHandle)
  return {
    dispatchId: worker.dispatchId,
    taskId: worker.taskId,
    runId: worker.runId,
    title: batch.taskTitles?.get(worker.taskId) ?? workerTaskTitle(task) ?? worker.taskId,
    agent: worker.provider?.id ?? provider ?? requestedAgent(workerDispatch?.start_options),
    state,
    activity: sessionWorkerActivity(worker, chatSessionId, chatStatusRows),
    ...sessionWorkerBackgroundWait(worker, state, chatSessionId, chatStatusRows),
    pendingQuestion: hasPendingQuestion(worker),
    liveness: worker.liveness.verdict,
    host: worker.host.kind,
    ...(worker.host.kind === 'remote' ? { hostEnvironmentId: worker.host.id } : {}),
    worktreeId: durable.worktreeId ?? structured?.worktreeId ?? null,
    address: durable.agentTerminalHandle ?? null,
    paneKey: structured ? null : durable.paneKey,
    chatSessionId,
    summary,
    ...(dispatch?.progress_note
      ? {
          progressNote: dispatch.progress_note,
          progressUpdatedAt: epochMs(dispatch.progress_updated_at)
        }
      : {}),
    startedAt: epochMs(dispatch?.dispatched_at ?? dispatch?.created_at ?? null) ?? Date.now(),
    settledAt
  }
}

/** A terminal worker's state comes with its fleet evidence; a chat worker binds no terminal, so its chat's row speaks. */
export function sessionWorkerActivity(
  worker: Pick<OrchestrationFleetWorker, 'stage' | 'liveness'>,
  chatSessionId: string | null,
  chatStatusRows: ReadonlyMap<string, Pick<AgentStatusIpcPayload, 'state'>>
): OrchestrationSessionWorkerActivity {
  if (worker.liveness.verdict !== 'live') {
    return worker.stage.activity === 'done' ? 'done' : 'unknown'
  }
  if (worker.stage.activity !== 'unknown' || !chatSessionId) {
    return worker.stage.activity
  }
  return chatStatusRows.get(chatPaneKey(chatSessionId))?.state ?? 'unknown'
}

/** A Dispatch a paired server runs as its own, projected from this Orca's record of the server's state. */
export function projectRemoteSessionWorker(
  record: RemoteDispatchListingRow
): OrchestrationSessionWorker {
  const terminal = isRemoteDispatchTerminal({
    status: record.status,
    worker_state: record.workerState
  })
  // A server reset abandons the dispatch without proving that its process stopped.
  const abandoned = record.workerState === 'abandoned'
  const reporting =
    record.status === 'dispatched' &&
    record.linkState === 'open' &&
    !['start_unknown', 'stop_unknown'].includes(record.workerState ?? '')
  const state: OrchestrationSessionWorker['state'] = !terminal
    ? reporting && record.taskSettledHere === 0
      ? 'working'
      : 'unverifiable'
    : record.workerState === null
      ? record.status === 'completed'
        ? 'completed'
        : 'failed'
      : record.workerState === 'succeeded'
        ? 'completed'
        : record.workerState === 'failed' || abandoned
          ? 'failed'
          : 'stopped'
  const progress =
    record.status === 'dispatched' && !record.taskSettledHere && !terminal && record.progressNote
      ? { note: record.progressNote, updatedAt: record.progressUpdatedAt }
      : null
  return {
    dispatchId: record.dispatchId,
    taskId: record.taskId,
    runId: record.runId,
    title: record.title,
    agent: record.agent,
    state,
    activity: 'unknown',
    pendingQuestion: record.pendingQuestion,
    liveness: terminal && !abandoned ? 'exited' : 'unverifiable',
    host: 'remote',
    hostEnvironmentId: record.environmentId,
    worktreeId: record.worktreeId,
    address: null,
    paneKey: null,
    chatSessionId: null,
    summary: record.summary,
    ...(progress
      ? {
          progressNote: progress.note,
          progressUpdatedAt: epochMs(progress.updatedAt)
        }
      : {}),
    startedAt: epochMs(record.createdAt) ?? Date.now(),
    settledAt: terminal ? epochMs(record.updatedAt) : null
  }
}

function epochMs(timestamp: string | null): number | null {
  const parsed = timestamp ? Date.parse(exposeUtcTimestamp(timestamp) ?? timestamp) : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}

/** Keeps terminal status rows and only the structured-chat status rows owned by `workerRows`. */
export function filterDispatchFleetStatusRows(
  allRows: AgentStatusIpcPayload[],
  workerRows: ReturnType<OrchestrationDb['listWorkerTerminalResources']> | undefined
): AgentStatusIpcPayload[] {
  if (!workerRows) {
    return allRows
  }
  const panes = relevantChatPanesForWorkers(workerRows)
  return panes ? allRows.filter((row) => !row.structuredHost || panes.has(row.paneKey)) : allRows
}

function relevantChatPanesForWorkers(
  workerRows: ReturnType<OrchestrationDb['listWorkerTerminalResources']>
): ReadonlySet<string> | null {
  const panes = new Set<string>()
  const records = readAgentSessionRecordStore()
  const resolveSession = records ? createLineageRunningSessionResolver(records) : null
  for (const row of workerRows) {
    const handle = row.agentTerminalHandle
    if (!handle) {
      continue
    }
    const chat = chatAssigneeSessionId(handle)
    const isStructured = isStructuredWorkerHandle(handle)
    const sessionId =
      chat ??
      (isStructured
        ? (sessionIdFromStructuredWorkerIncarnation(row.resource?.process_incarnation) ??
          structuredWorkerIdentities.get(handle)?.sessionId ??
          null)
        : null)
    if (isStructured && !sessionId) {
      return null
    }
    if (!sessionId) {
      continue
    }
    if (!resolveSession) {
      return null
    }
    panes.add(chatPaneKey(sessionId))
    const running = resolveSession(sessionId)
    if (running.kind === 'here') {
      panes.add(chatPaneKey(running.sessionId))
    }
  }
  return panes
}
