import { boundProgressNote } from '../../../rpc/methods/orchestration/messaging/worker-status-note'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { lastCoordinatorReportAt } from '../../db/messages/last-coordinator-report'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { escalateWorkerFailure } from '../reports/worker-failure-escalation'
import {
  commandDeadlineLeadId,
  WORKER_COMMAND_WAIT_MS,
  WORKER_MODEL_WAIT_MS
} from './worker-command-deadline-policy'
import {
  describeCommandSecondDeadlineLeadNote,
  WORKER_COMMAND_SECOND_DEADLINE_SUBJECT
} from './worker-command-wait-wording'
import {
  relayWorkerMail,
  stopReportId,
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import { redactFailure } from './worker-turn-stop-wording'
import { recordWorkerModelWaitStall } from './worker-model-wait-stalls'

export { WORKER_COMMAND_WAIT_MS, WORKER_MODEL_WAIT_MS }

/** A worker's turn is still open, or ended while a command runs. These notices leave it running. */
export type WorkerModelWaitNotice = {
  from: string
  /** `retrying`: first provider retry. `waiting`: 10m model silence. `command-wait`: 2nd command deadline. */
  kind: 'retrying' | 'waiting' | 'command-wait'
  /** The turn or wait stretch the notice is about: a second notice of the same one is a no-op. */
  stretchKey: string
  /** A chat worker's retry words, from its journal. A terminal worker sends none. */
  lastSeen?: string
  waitedMs?: number
  /** For `command-wait`: open vs ended turn, running command labels, deadline, wait start, and last words. */
  turn?: 'open' | 'ended'
  commands?: readonly string[]
  deadlineMs?: number
  waitStartedAt?: number
  lastOutput?: string
  reportMissingOutput?: boolean
  /** Claude's transcript shows no model request since its last tool returned, at this time. */
  toolReturnedAt?: number
  /** Receives a disposer that removes this recorded stall when its owning watch clears or ends. */
  onStallRecorded?: (clear: () => void) => void
}

const LAST_SEEN_MAX_CHARS = 300

function readLastReportAt(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  atOrBefore: number
): number | undefined | 'unknown' {
  try {
    return lastCoordinatorReportAt(db, target, atOrBefore)
  } catch {
    return 'unknown'
  }
}

/** Ensures the coordinator was told once per stretch. */
export function reportWorkerModelWait(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  notice: WorkerModelWaitNotice,
  deps: WorkerTurnStopReportDeps,
  commandWaitPaused = false
): boolean | 'stopping' {
  const dispatchId = workerTurnStopDispatchId(target)
  const commandWait = notice.kind === 'command-wait'
  if (commandWait && db.isWorkerStopRequested(dispatchId)) {
    return 'stopping'
  }
  if (commandWait && commandWaitPaused) {
    return false
  }
  const presence = readWorkerPresence(db, dispatchId)?.presence
  const presenceAllowed =
    presence === undefined ||
    presence === 'working' ||
    (commandWait && notice.turn === 'ended' && presence === 'resting')
  if (
    !presenceAllowed ||
    (!commandWait && db.isWorkerStopRequested(dispatchId)) ||
    (target.kind === 'local' && !isOpen(db, dispatchId))
  ) {
    return false
  }
  const since =
    notice.toolReturnedAt ??
    notice.waitStartedAt ??
    Date.now() - (notice.waitedMs ?? WORKER_MODEL_WAIT_MS)
  if (notice.kind === 'waiting' && notice.onStallRecorded) {
    const clear = recordWorkerModelWaitStall(
      dispatchId,
      notice.toolReturnedAt === undefined
        ? { since }
        : { since, toolReturnedAt: notice.toolReturnedAt }
    )
    notice.onStallRecorded(clear)
  }
  const id = commandWait
    ? commandDeadlineLeadId(dispatchId, notice.stretchKey)
    : stopReportId(dispatchId, `model-${notice.kind}:${notice.stretchKey}`)
  const subject = commandWait
    ? WORKER_COMMAND_SECOND_DEADLINE_SUBJECT
    : notice.kind === 'retrying'
      ? 'Worker is retrying the model API'
      : 'Worker has made no progress'
  const lastReportAt = commandWait ? readLastReportAt(db, target, Date.now()) : undefined
  const payload = {
    dispatchId,
    handle: notice.from,
    modelWait: notice.kind,
    ...(notice.lastSeen ? { lastSeen: modelWaitLastSeenLine(notice.lastSeen) } : {}),
    ...(notice.toolReturnedAt !== undefined
      ? { toolReturnedAt: new Date(notice.toolReturnedAt).toISOString() }
      : {}),
    ...(commandWait && notice.deadlineMs !== undefined ? { deadlineMs: notice.deadlineMs } : {})
  }
  const describe = (task: string) =>
    commandWait
      ? describeCommandSecondDeadlineLeadNote({
          from: notice.from,
          task,
          dispatchId,
          turn: notice.turn ?? 'open',
          commands: notice.commands ?? [],
          deadlineMs: notice.deadlineMs ?? WORKER_COMMAND_WAIT_MS,
          waitStartedAt: notice.waitStartedAt,
          waitedMs: notice.waitedMs ?? (notice.deadlineMs ?? WORKER_COMMAND_WAIT_MS) * 2,
          lastReportAt,
          lastOutput: notice.lastOutput,
          reportMissingOutput: notice.reportMissingOutput
        })
      : describeModelWait(notice, task)
  const notify = deps.notify
  try {
    if (target.kind === 'remote') {
      relayWorkerMail(db, target.attachment, {
        id,
        from: notice.from,
        subject,
        body: describe(target.attachment.task_id),
        payload,
        ...(notice.kind === 'retrying' ? { notice: true as const } : {})
      })
      return true
    }
    const { dispatch } = target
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
        describe: (task) => ({ subject, body: describe(task) }),
        payload: { taskId: dispatch.task_id, ...payload }
      },
      notify
    )
    return sent !== null || db.getMessageById(id) !== undefined
  } catch (error) {
    console.warn('[orchestration] failed to report a worker wait notice', dispatchId, error)
    return false
  }
}

function describeModelWait(notice: WorkerModelWaitNotice, task: string): string {
  const seen = notice.lastSeen
    ? ` Last seen: ${sentence(modelWaitLastSeenLine(notice.lastSeen))}`
    : ''
  if (notice.kind === 'retrying') {
    return `Worker ${notice.from} is retrying a model API error on task ${task}.${seen} It is still working; nothing was stopped.`
  }
  const minutes = Math.round((notice.waitedMs ?? WORKER_MODEL_WAIT_MS) / 60_000)
  if (notice.toolReturnedAt !== undefined) {
    const at = new Date(notice.toolReturnedAt).toISOString()
    return `Worker ${notice.from} has made no progress on task ${task} for ${minutes} min. Its transcript records no model request since the tool returned at ${at}, so it looks stuck after a tool call.${seen} It is still running; nothing was stopped.`
  }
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
