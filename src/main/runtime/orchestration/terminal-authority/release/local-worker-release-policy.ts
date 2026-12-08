import {
  listWorkerBoundTerminals,
  setupBindingOutlivesWorker
} from '../../db/worker-terminal/worker-bound-terminals'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { localWorkerPolicyEnabled, verifyLocalWorkerRelease } from '../../local-worker-policy'
import { WORKER_SETTLED_STATES, type WorkerTerminalResourceRow } from './worker-terminal-ownership'
import type { WorkerTerminalReleaseRuntime } from './worker-terminal-release-runtime'

export function eligibleLocalWorkerReport(
  runtime: WorkerTerminalReleaseRuntime,
  db: OrchestrationDb,
  resource: WorkerTerminalResourceRow
): boolean {
  const id = resource.owner_dispatch_id
  const worker = db.getWorkerDispatch(id)
  const dispatch = db.getDispatchContextById(id)
  const task = dispatch && db.getTask(dispatch.task_id)
  if (worker?.state !== 'succeeded' || !task?.result) {
    return false
  }
  try {
    const report: unknown = JSON.parse(task.result)
    if (
      !report ||
      typeof report !== 'object' ||
      !('messageId' in report) ||
      typeof report.messageId !== 'string'
    ) {
      return false
    }
    const message = db.getMessageById(report.messageId)
    if (
      message?.type !== 'worker_done' ||
      (!message.delivered_at && !message.read) ||
      !db.getAttemptObservationFacts(id).some((fact) => fact.id === `worker_report:${message.id}`)
    ) {
      return false
    }
  } catch {
    return false
  }
  if (db.awaitsAnswerToLatestQuestion(id)) {
    return false
  }
  if (
    listWorkerBoundTerminals(db, resource.origin_dispatch_id).some(
      (bound) => setupBindingOutlivesWorker(db, runtime, bound) === 'running'
    )
  ) {
    return false
  }
  const helpers = db.listHelperDispatchIds(id)
  const visited = new Set([id])
  while (helpers.length > 0) {
    const helper = helpers.pop()
    if (!helper || visited.has(helper) || visited.size >= 200) {
      return false
    }
    visited.add(helper)
    const state =
      db.getWorkerDispatch(helper)?.state ?? db.getRemoteDispatchAttachment(helper)?.state
    if (!state || !WORKER_SETTLED_STATES.some((settled) => settled === state)) {
      return false
    }
    helpers.push(...db.listHelperDispatchIds(helper))
  }
  return true
}

export async function publishedLocalWorkerCheckout(
  runtime: WorkerTerminalReleaseRuntime,
  resource: WorkerTerminalResourceRow
): Promise<boolean> {
  if (!resource.worktree_id || !runtime.showManagedWorktree) {
    return false
  }
  try {
    const worktree = await runtime.showManagedWorktree(
      `id:${resource.worktree_id}`,
      LOCAL_EXECUTION_HOST_ID,
      { matchFolders: false }
    )
    return (
      worktree.id === resource.worktree_id &&
      !worktree.isBare &&
      !worktree.isArchived &&
      (await verifyLocalWorkerRelease(worktree.path, worktree.branch, worktree.pushTarget))
    )
  } catch {
    return false
  }
}

export function releaseProofKey(row: WorkerTerminalResourceRow): string {
  return JSON.stringify([
    row.id,
    row.owner_dispatch_id,
    row.worktree_id,
    row.terminal_handle,
    row.pane_key,
    row.process_incarnation,
    row.auto_release_at
  ])
}

export async function deferUnverifiedLocalAutoRelease(
  runtime: WorkerTerminalReleaseRuntime,
  db: OrchestrationDb,
  resource: WorkerTerminalResourceRow
): Promise<boolean> {
  if (!localWorkerPolicyEnabled()) {
    return false
  }
  const published =
    eligibleLocalWorkerReport(runtime, db, resource) &&
    (await publishedLocalWorkerCheckout(runtime, resource))
  const current = db.getWorkerTerminalResource(resource.id)
  if (current?.owner_dispatch_id !== resource.owner_dispatch_id) {
    return true
  }
  if (!current.auto_release_at) {
    // An explicit release may supersede this request while Git is running.
    return current.release_state !== 'requested' && current.release_state !== 'releasing'
  }
  if (
    published &&
    releaseProofKey(current) === releaseProofKey(resource) &&
    db.workerAutoReleaseEnabled?.() !== false &&
    eligibleLocalWorkerReport(runtime, db, current)
  ) {
    return false
  }
  db.deferWorkerTerminalAutoRelease(resource.id)
  if (current.pane_key && !runtime.isWorkerAgentInTurn(current)) {
    db.restartWorkerTerminalAutoRelease(current.pane_key)
  }
  return true
}
