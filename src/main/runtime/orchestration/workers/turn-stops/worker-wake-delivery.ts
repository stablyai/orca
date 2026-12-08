import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import type { OrchestrationDb } from '../../db/orchestration-db'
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

const COMMAND_LABEL_MAX_CHARS = 300

export type WorkerWakeUnreachableReason =
  | { kind: 'closed-chat' }
  | { kind: 'usage-limit'; detail?: string }
  | { kind: 'adopted-turn'; detail?: string }
  | { kind: 'legacy-remote' }
  | { kind: 'detached'; detail?: string }
  | { kind: 'held'; detail: string }

export type WorkerWakeabilityCheck = (
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch
) => WorkerWakeUnreachableReason | null | Promise<WorkerWakeUnreachableReason | null>

export type WorkerCommandWakeInput = {
  db: OrchestrationDb
  target: WorkerTurnStopDispatch
  from: string
  /** Deterministic id for the wake message inserted into `dispatch:<id>`. */
  wakeMessageId: string
  /** Stable dedupe key for an unwakeable-worker escalation to the lead. */
  dedupeKey: string
  /** Whether this wake is for a command that ended or a wait that reached its deadline. */
  trigger: 'command-ended' | 'deadline'
  /** Human-readable deadline label (for example `55 min`), when `trigger === 'deadline'`. */
  deadlineLabel?: string
  commands?: readonly string[]
  subject: string
  body: string
  /** Skip inserting a command-end wake when unread mail already wakes the idle worker. */
  skipIfUnread?: boolean
  /** Optional JSON payload stored on the wake message (for example exact deadline timestamp). */
  payload?: string
  /** Optional liveness guard re-checked after any async wakeability probe before sending. */
  isStillValid?: () => boolean
  deps: Pick<WorkerTurnStopReportDeps, 'notify' | 'checkWorkerWakeability'>
}

export type WorkerCommandWakeOutcome =
  | { outcome: 'woke-worker' }
  | { outcome: 'already-sent' }
  | { outcome: 'skipped-closed' }
  | { outcome: 'failed' }
  | { outcome: 'reported-lead'; reason: WorkerWakeUnreachableReason }

function isOpenLocalDispatch(db: OrchestrationDb, dispatchId: string): boolean {
  const status = db.getDispatchContextById(dispatchId)?.status
  return (
    (status === 'pending' || status === 'dispatched') &&
    db.getWorkerDispatch(dispatchId)?.state !== 'starting' &&
    !db.isWorkerStopRequested(dispatchId)
  )
}

function sanitizeCommand(command: string): string {
  const line = redactFailure(command).replace(/\s+/g, ' ').trim()
  return line.length > COMMAND_LABEL_MAX_CHARS
    ? `${line.slice(0, COMMAND_LABEL_MAX_CHARS - 1)}\u2026`
    : line
}

export function describeUnreachableReason(reason: WorkerWakeUnreachableReason): string {
  switch (reason.kind) {
    case 'closed-chat':
      return 'its chat was closed'
    case 'usage-limit':
      return reason.detail ? `it hit its usage limit (${reason.detail})` : 'it hit its usage limit'
    case 'adopted-turn':
      return reason.detail
        ? `its active turn cannot take mail (${reason.detail})`
        : 'its active turn cannot take mail while still running'
    case 'legacy-remote':
      return 'it runs on a legacy paired-server attachment that cannot receive a local wake'
    case 'detached':
      return reason.detail ?? 'its session or terminal is detached'
    case 'held':
      return reason.detail
  }
}

function describeUnwakeableWorker(
  input: Pick<WorkerCommandWakeInput, 'from' | 'trigger' | 'deadlineLabel' | 'commands'> & {
    dispatchId: string
    task: string
    reason: WorkerWakeUnreachableReason
  }
): { subject: string; body: string } {
  const sanitized = (input.commands ?? []).map(sanitizeCommand).filter((c) => c.length > 0)
  const named = sanitized[0] ? `\`${sanitized[0]}\`` : 'its running command'
  const more = sanitized.length > 1 ? ` (and ${sanitized.length - 1} more)` : ''
  const why = describeUnreachableReason(input.reason)
  const subject =
    input.trigger === 'command-ended'
      ? 'Worker could not be woken after its command ended'
      : 'Worker could not be woken at its command deadline'
  const event =
    input.trigger === 'command-ended'
      ? `Worker ${input.from}'s background command ${named}${more} ended on task ${input.task}, but Orca could not wake it because ${why}.`
      : `Worker ${input.from}'s wait on ${named}${more} reached ${input.deadlineLabel ?? 'its deadline'} on task ${input.task}, but Orca could not wake it because ${why}.`
  return {
    subject,
    body: [
      event,
      'Nothing was stopped. Orca sends no further reminder for this wait.',
      `Check it with your Orca CLI's \`orchestration worker-read --dispatch ${input.dispatchId}\`, or stop it with \`orchestration worker-stop --dispatch ${input.dispatchId}\`.`
    ].join('\n')
  }
}

function reportUnwakeableWorker(
  input: WorkerCommandWakeInput,
  reason: WorkerWakeUnreachableReason
): WorkerCommandWakeOutcome {
  const { db, target, deps } = input
  const dispatchId = workerTurnStopDispatchId(target)
  const id = stopReportId(dispatchId, `unwakeable:${input.dedupeKey}`)
  const payload = {
    dispatchId,
    handle: input.from,
    unwakeable: reason.kind,
    trigger: input.trigger
  }
  if (target.kind === 'remote') {
    const { subject, body } = describeUnwakeableWorker({
      ...input,
      dispatchId,
      task: target.attachment.task_id,
      reason
    })
    relayWorkerMail(db, target.attachment, {
      id,
      from: input.from,
      subject,
      body,
      payload
    })
    return { outcome: 'reported-lead', reason }
  }
  const { dispatch } = target
  const sent = escalateWorkerFailure(
    db,
    dispatch,
    {
      id,
      from: input.from,
      mailbox: () => dispatchReportMailbox(db, dispatch),
      describe: (task) => describeUnwakeableWorker({ ...input, dispatchId, task, reason }),
      payload: { taskId: dispatch.task_id, ...payload }
    },
    deps.notify
  )
  // Distinguish a committed (or already-stored) escalation from a failed DB write so callers can retry.
  if (sent === null && db.getMessageById(id) === undefined) {
    return { outcome: 'failed' }
  }
  return { outcome: 'reported-lead', reason }
}

function finishWakeDelivery(
  input: WorkerCommandWakeInput,
  unreachable: WorkerWakeUnreachableReason | null
): WorkerCommandWakeOutcome {
  const { db, target, deps } = input
  if (input.isStillValid && !input.isStillValid()) {
    return { outcome: 'skipped-closed' }
  }
  if (target.kind === 'local' && !isOpenLocalDispatch(db, target.dispatch.id)) {
    return { outcome: 'skipped-closed' }
  }
  if (unreachable !== null) {
    return reportUnwakeableWorker(input, unreachable)
  }
  if (target.kind === 'remote') {
    return reportUnwakeableWorker(input, { kind: 'legacy-remote' })
  }
  const to = `dispatch:${target.dispatch.id}`
  if (db.getMessageById(input.wakeMessageId) || (input.skipIfUnread && db.hasUnreadMessages(to))) {
    return { outcome: 'already-sent' }
  }
  try {
    const message = db.insertMessage({
      id: input.wakeMessageId,
      from: BACKGROUND_WAKE_SENDER,
      to,
      subject: input.subject,
      body: input.body,
      ...(input.payload !== undefined ? { payload: input.payload } : {}),
      runId: target.dispatch.run_id
    })
    deps.notify(message.to_handle, message.type)
    return { outcome: 'woke-worker' }
  } catch (error) {
    console.warn(
      '[orchestration] inserting a worker command wake failed',
      target.dispatch.id,
      error
    )
    return db.getMessageById(input.wakeMessageId) !== undefined
      ? { outcome: 'woke-worker' }
      : { outcome: 'failed' }
  }
}

/** Shared reliable worker-wake delivery for command completion and command deadlines.
 *  Runs synchronously when the wakeability check is synchronous so timer-driven tests stay exact. */
export function deliverWorkerCommandWake(
  input: WorkerCommandWakeInput
): WorkerCommandWakeOutcome | Promise<WorkerCommandWakeOutcome> {
  const { db, target, deps } = input
  if (target.kind === 'remote') {
    return reportUnwakeableWorker(input, { kind: 'legacy-remote' })
  }
  if (!isOpenLocalDispatch(db, target.dispatch.id)) {
    return { outcome: 'skipped-closed' }
  }
  const checked = deps.checkWorkerWakeability?.(db, target) ?? null
  if (checked instanceof Promise) {
    return checked
      .catch((error: unknown) => {
        console.warn(
          '[orchestration] checking worker wakeability failed',
          target.dispatch.id,
          error
        )
        return null
      })
      .then((reason) => finishWakeDelivery(input, reason))
  }
  return finishWakeDelivery(input, checked)
}
