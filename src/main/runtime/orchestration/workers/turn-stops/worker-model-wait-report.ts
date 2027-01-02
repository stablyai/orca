import { relayWorkerMail } from './worker-stop-report-relay'
import { boundProgressNote } from '../../../rpc/methods/orchestration/messaging/worker-status-note'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { escalateWorkerFailure } from '../reports/worker-failure-escalation'
import {
  stopReportId,
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import { redactFailure } from './worker-turn-stop-wording'
import { recordWorkerModelWaitStall } from './worker-model-wait-stalls'
import { sliceAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'

/** A worker's turn is still open. These notices leave it running. */
export type WorkerModelWaitNotice = {
  from: string
  /** `retrying`: the provider's first retry. `waiting`: model silence. `waiting-followup`: 2h silence follow-up. `tool-quiet`: tool silence. */
  kind: 'retrying' | 'waiting' | 'waiting-followup' | 'tool-quiet'
  /** The turn or stretch the notice is about: a second notice of the same one is a no-op. */
  stretchKey: string
  /** A chat worker's retry words, from its journal. A terminal worker sends none: its screen
   *  can show anything. */
  lastSeen?: string
  /** When the silence began. The computer may have slept since, which `waitedMs` leaves out. */
  since?: number
  waitedMs?: number
  toolName?: string
  /** Claude's transcript shows no model request since its last tool returned, at this time. */
  toolReturnedAt?: number
  /** Asked whenever the recorded stall is read: false once the worker sleeps as planned. */
  stillSilent?: () => boolean
  /** The chat's running tools could not be read, so silence may be a quiet tool, never a hang. */
  toolsUnread?: true
  /** Receives a disposer that removes this recorded stall when its owning watch clears or ends. */
  onStallRecorded?: (clear: () => void) => void
  /** Receives a disposer that puts back the progress note this retry replaced. */
  onRetryRecorded?: (clear: () => void) => void
}

export const WORKER_MODEL_WAIT_MS = 10 * 60_000
export const WORKER_MODEL_WAIT_FOLLOWUP_MS = 2 * 60 * 60_000
export const WORKER_QUIET_TOOL_WAIT_MS = 15 * 60_000

const LAST_SEEN_MAX_CHARS = 300

/** Ensures the coordinator was told once per stretch. */
export function reportWorkerModelWait(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  notice: WorkerModelWaitNotice,
  deps: WorkerTurnStopReportDeps,
  waitPaused = false
): boolean | 'stopping' {
  const dispatchId = workerTurnStopDispatchId(target)
  const quietTool = notice.kind === 'tool-quiet'
  const followup = notice.kind === 'waiting-followup'
  if (quietTool && db.workerStops.isWorkerStopRequested(dispatchId)) {
    return 'stopping'
  }
  if (quietTool && waitPaused) {
    return false
  }
  const presence = readWorkerPresence(db, dispatchId)?.presence
  // At rest or gone, the worker's own report says what happened.
  if (
    (presence !== undefined && presence !== 'working') ||
    (!quietTool && db.workerStops.isWorkerStopRequested(dispatchId)) ||
    (target.kind === 'local' && !isOpen(db, dispatchId))
  ) {
    return false
  }
  const toolName = notice.toolName ? modelWaitLastSeenLine(notice.toolName) : undefined
  const since =
    notice.toolReturnedAt ?? notice.since ?? Date.now() - (notice.waitedMs ?? WORKER_MODEL_WAIT_MS)
  if ((notice.kind === 'waiting' || followup) && notice.onStallRecorded) {
    const clear = recordWorkerModelWaitStall(
      dispatchId,
      notice.toolReturnedAt === undefined
        ? { since }
        : { since, toolReturnedAt: notice.toolReturnedAt },
      notice.stillSilent
    )
    notice.onStallRecorded(clear)
  }
  if (followup && waitPaused) {
    return false
  }
  const id = stopReportId(dispatchId, `model-${notice.kind}:${notice.stretchKey}`)
  const subject =
    notice.kind === 'tool-quiet'
      ? 'Worker tool has gone quiet'
      : notice.kind === 'retrying'
        ? 'Worker is retrying the model API'
        : followup
          ? 'Worker has shown no new activity for 2 hours'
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
      const body = describeModelWait(notice, target.attachment.task_id, dispatchId, toolName)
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
      const before = db.dispatches.getDispatchContextById(dispatchId)
      if (before?.status !== 'dispatched') {
        return false
      }
      const recorded = db.workerProgress.recordWorkerProgress({
        dispatchId,
        note: modelWaitRetryProgressNote(notice.lastSeen)
      })
      notice.onRetryRecorded?.(() => {
        db.workerProgress.recordWorkerProgress({
          dispatchId,
          note: before.progress_note,
          at: before.progress_updated_at ?? undefined,
          replaces: recorded
        })
      })
      return true
    }
    const write = (): boolean => {
      const sent = escalateWorkerFailure(
        db,
        dispatch,
        {
          id,
          from: notice.from,
          mailbox: () => dispatchReportMailbox(db, dispatch),
          describe: (task) => ({
            subject,
            body: describeModelWait(notice, task, dispatchId, toolName)
          }),
          payload: { taskId: dispatch.task_id, ...payload }
        },
        (handle, type) => notify(handle, type, id)
      )
      // Already in mail from an earlier try is sent too.
      return sent !== null || db.inbox.getMessageById(id) !== undefined
    }
    // Silence with no tool running is a hang: the worker moves to its next fallback agent, if it has
    // one. A quiet tool, a provider retry in this turn or the 2-hour reminder never moves it.
    const hung = {
      from: notice.from,
      reason: 'errored' as const,
      lastOutput: undefined,
      hung: true as const,
      hungStretch: notice.stretchKey
    }
    if (
      notice.kind === 'waiting' &&
      !notice.lastSeen &&
      !notice.toolsUnread &&
      // Nothing here is stored for later: the notice counts once the move takes it.
      deps.agentFallback?.(db, dispatch, hung, write, () => {})
    ) {
      return true
    }
    return write()
  } catch (error) {
    console.warn(
      '[orchestration] failed to report a worker waiting on its model',
      dispatchId,
      error
    )
    return false
  }
}

function describeModelWait(
  notice: WorkerModelWaitNotice,
  task: string,
  dispatchId: string,
  toolName?: string
): string {
  if (notice.kind === 'waiting-followup') {
    return `Worker ${notice.from} has shown no new activity for 2 hours. Check its latest output with orca orchestration worker-read --dispatch ${dispatchId} and decide whether to intervene. The worker is still running. This is the last reminder for this turn.`
  }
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
    ? `${sliceAtCodeUnitLimit(line, LAST_SEEN_MAX_CHARS - 1)}\u2026`
    : line
}

function isOpen(db: OrchestrationDb, dispatchId: string): boolean {
  const status = db.dispatches.getDispatchContextById(dispatchId)?.status
  return status === 'pending' || status === 'dispatched'
}

function sentence(text: string): string {
  return /[.!?\u2026]$/u.test(text) ? text : `${text}.`
}
