import type {
  FleetDurableWorker,
  OrchestrationFleetWorker
} from '../../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import {
  ORCHESTRATION_SESSION_WORKER_SUMMARY_MAX,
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
import { structuredWorkerIdentities } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import type { BatchedDispatchWorkerRows } from '../../../../orchestration/db/dispatch-context/batch-worker-lineage'
import { sessionWorkerBackgroundWait } from './session-worker-background-wait'
import { sessionWorkerState } from './session-worker-state'
import { sliceAtCodeUnitLimit } from '../../../../../../shared/text/surrogate-safe-text-slice'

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
  const settledAt =
    state === 'working' || state === 'unverifiable'
      ? null
      : (epochMs(dispatch?.completed_at ?? null) ?? null)
  const chatSessionId = structured?.sessionId ?? chatAssigneeSessionId(durable.agentTerminalHandle)
  const asleep = worker.liveness.verdict === 'live' && worker.liveness.agentAsleep === true
  return {
    dispatchId: worker.dispatchId,
    taskId: worker.taskId,
    runId: worker.runId,
    title: workerTaskTitle(task) ?? worker.taskId,
    agent: worker.provider?.id ?? provider ?? requestedAgent(workerDispatch?.start_options),
    state,
    activity: sessionWorkerActivity(worker, chatSessionId, chatStatusRows),
    // An asleep worker's agent runs nothing, so a background wait its last row named is over.
    ...(asleep ? {} : sessionWorkerBackgroundWait(worker, state, chatSessionId, chatStatusRows)),
    pendingQuestion: hasPendingQuestion(worker),
    liveness: worker.liveness.verdict,
    ...(asleep ? { agentAsleep: true as const } : {}),
    host: worker.host.kind,
    ...(worker.host.kind === 'remote' ? { hostEnvironmentId: worker.host.id } : {}),
    worktreeId: durable.worktreeId ?? structured?.worktreeId ?? null,
    address: durable.agentTerminalHandle ?? null,
    paneKey: structured ? null : durable.paneKey,
    chatSessionId,
    summary: task?.result ? workerResultSummary(task.result) : null,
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
    return 'unknown'
  }
  if (worker.stage.activity !== 'unknown' || !chatSessionId) {
    return worker.stage.activity
  }
  const row = chatStatusRows.get(chatPaneKey(chatSessionId))?.state ?? 'unknown'
  // No agent runs while asleep: a row left saying working is not current.
  return worker.liveness.agentAsleep && row === 'working' ? 'unknown' : row
}

/** A worker report is stored as JSON; its body (else its short subject) is the readable result. */
export function workerResultSummary(result: string): string | null {
  let text = result
  try {
    const parsed: unknown = JSON.parse(result)
    if (parsed && typeof parsed === 'object') {
      const subject = 'subject' in parsed ? parsed.subject : null
      const body = 'body' in parsed ? parsed.body : null
      text =
        typeof body === 'string' && body.trim() ? body : typeof subject === 'string' ? subject : ''
    }
  } catch {
    // A plain-text result is its own summary.
  }
  const clipped = sliceAtCodeUnitLimit(text.trim(), ORCHESTRATION_SESSION_WORKER_SUMMARY_MAX)
  return clipped || null
}

function epochMs(timestamp: string | null): number | null {
  const parsed = timestamp ? Date.parse(exposeUtcTimestamp(timestamp) ?? timestamp) : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}
