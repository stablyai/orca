import { boundProgressNote } from '../../../rpc/methods/orchestration/messaging/worker-status-note'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { escalateWorkerFailure } from '../reports/worker-failure-escalation'
import {
  relayWorkerMail,
  stopReportId,
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import { redactFailure } from './worker-turn-stop-wording'
import { recordWorkerModelWaitStall } from './worker-model-wait-stalls'

/** A worker's turn is still open. These notices leave it running. */
export type WorkerModelWaitNotice = {
  from: string
  /** `retrying`: the provider's first retry. `waiting`: model silence. `tool-quiet`: tool silence. */
  kind: 'retrying' | 'waiting' | 'tool-quiet'
  /** The turn or stretch the notice is about: a second notice of the same one is a no-op. */
  stretchKey: string
  /** A chat worker's retry words, from its journal. A terminal worker sends none: its screen
   *  can show anything. */
  lastSeen?: string
  waitedMs?: number
  toolName?: string
  /** Claude's transcript shows no model request since its last tool returned, at this time. */
  toolReturnedAt?: number
  /** Receives a disposer that removes this recorded stall when its owning watch clears or ends. */
  onStallRecorded?: (clear: () => void) => void
}

export const WORKER_MODEL_WAIT_MS = 10 * 60_000
export const WORKER_QUIET_TOOL_WAIT_MS = 15 * 60_000

const LAST_SEEN_MAX_CHARS = 300

export function canReportWorkerModelWait(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch
): boolean {
  return workerModelWaitEligibility(db, target) === true
}

function workerModelWaitEligibility(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  quietTool?: { paused: boolean }
): boolean | 'stopping' {
  const dispatchId = workerTurnStopDispatchId(target)
  if (quietTool && db.isWorkerStopRequested(dispatchId)) {
    return 'stopping'
  }
  if (quietTool?.paused) {
    return false
  }
  const presence = readWorkerPresence(db, dispatchId)?.presence
  // At rest or gone, the worker's own report says what happened.
  return (
    (presence === undefined || presence === 'working') &&
    (quietTool !== undefined || !db.isWorkerStopRequested(dispatchId)) &&
    (target.kind !== 'local' || isOpen(db, dispatchId))
  )
}

/** Ensures the coordinator was told once per stretch. */
export function reportWorkerModelWait(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  notice: WorkerModelWaitNotice,
  deps: WorkerTurnStopReportDeps,
  quietToolPaused = false
): boolean | 'stopping' {
  const dispatchId = workerTurnStopDispatchId(target)
  const eligible = workerModelWaitEligibility(
    db,
    target,
    notice.kind === 'tool-quiet' ? { paused: quietToolPaused } : undefined
  )
  if (eligible !== true) {
    return eligible
  }
  const toolName = notice.toolName ? modelWaitLastSeenLine(notice.toolName) : undefined
  const since = notice.toolReturnedAt ?? Date.now() - (notice.waitedMs ?? WORKER_MODEL_WAIT_MS)
  if (notice.kind === 'waiting' && notice.onStallRecorded) {
    const clear = recordWorkerModelWaitStall(
      dispatchId,
      notice.toolReturnedAt === undefined
        ? { since }
        : { since, toolReturnedAt: notice.toolReturnedAt }
    )
    notice.onStallRecorded(clear)
  }
  const id = stopReportId(dispatchId, `model-${notice.kind}:${notice.stretchKey}`)
  const subject =
    notice.kind === 'tool-quiet'
      ? 'Worker tool has gone quiet'
      : notice.kind === 'retrying'
        ? 'Worker is retrying the model API'
        : 'Worker has made no progress'
  const payload = {
    dispatchId,
    handle: notice.from,
    modelWait: notice.kind,
    ...(notice.lastSeen ? { lastSeen: modelWaitLastSeenLine(notice.lastSeen) } : {}),
    ...(notice.toolReturnedAt !== undefined
      ? { toolReturnedAt: new Date(notice.toolReturnedAt).toISOString() }
      : {})
  }
  const notify = deps.notify
  try {
    if (target.kind === 'remote') {
      const body = describeModelWait(notice, target.attachment.task_id, toolName)
      relayWorkerMail(db, target.attachment, {
        id,
        from: notice.from,
        subject,
        body,
        payload,
        ...(notice.kind === 'retrying' ? { notice: true as const } : {})
      })
      return true
    }
    const { dispatch } = target
    // A provider retry is informational: record it passively on the dispatch without waking the coordinator.
    if (notice.kind === 'retrying') {
      if (db.getDispatchContextById(dispatchId)?.status !== 'dispatched') {
        return false
      }
      db.recordWorkerProgress({
        dispatchId,
        note: modelWaitRetryProgressNote(notice.lastSeen)
      })
      return true
    }
    const sent = escalateWorkerFailure(
      db,
      dispatch,
      {
        id,
        from: notice.from,
        mailbox: () => dispatchReportMailbox(db, dispatch),
        describe: (task) => ({ subject, body: describeModelWait(notice, task, toolName) }),
        payload: { taskId: dispatch.task_id, ...payload }
      },
      notify
    )
    // Already in mail from an earlier try is sent too.
    return sent !== null || db.getMessageById(id) !== undefined
  } catch (error) {
    console.warn(
      '[orchestration] failed to report a worker waiting on its model',
      dispatchId,
      error
    )
    return false
  }
}

function describeModelWait(notice: WorkerModelWaitNotice, task: string, toolName?: string): string {
  const seen = notice.lastSeen
    ? ` Last seen: ${sentence(modelWaitLastSeenLine(notice.lastSeen))}`
    : ''
  if (notice.kind === 'retrying') {
    return `Worker ${notice.from} is retrying a model API error on task ${task}.${seen} It is still working; nothing was stopped.`
  }
  const minutes = Math.round((notice.waitedMs ?? WORKER_MODEL_WAIT_MS) / 60_000)
  if (notice.kind === 'tool-quiet') {
    const tool = toolName ? ` from ${toolName}` : ''
    return `Worker ${notice.from} has shown no tool output${tool} on task ${task} for ${minutes} min. It is still running; nothing was stopped.`
  }
  if (notice.toolReturnedAt !== undefined) {
    const at = new Date(notice.toolReturnedAt).toISOString()
    return `Worker ${notice.from} has made no progress on task ${task} for ${minutes} min. Its transcript records no model request since the tool returned at ${at}, so it looks stuck after a tool call.${seen} It is still running; nothing was stopped.`
  }
  // Inferred from silence, so it names no cause.
  return `Worker ${notice.from} has made no progress on task ${task} for ${minutes} min. It may be waiting on a slow reply, stuck on a tool, or the machine may be busy.${seen} It is still running; nothing was stopped.`
}

function modelWaitRetryProgressNote(lastSeen?: string): string {
  return boundProgressNote(
    lastSeen
      ? `Retrying the model API: ${modelWaitLastSeenLine(lastSeen)}`
      : 'Retrying the model API'
  )
}

/** The screen line as mail carries it: one line, capped, with no capability or credential it showed. */
export function modelWaitLastSeenLine(text: string): string {
  const line = redactFailure(text).replace(/\s+/g, ' ').trim()
  return line.length > LAST_SEEN_MAX_CHARS
    ? `${line.slice(0, LAST_SEEN_MAX_CHARS - 1)}\u2026`
    : line
}

function isOpen(db: OrchestrationDb, dispatchId: string): boolean {
  const status = db.getDispatchContextById(dispatchId)?.status
  return status === 'pending' || status === 'dispatched'
}

function sentence(text: string): string {
  return /[.!?\u2026]$/u.test(text) ? text : `${text}.`
}
