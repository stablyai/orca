import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { dispatchReportMailbox } from '../../workers/reports/dispatch-report-mailbox'
import { isDispatchAssignee } from '../dispatch-context/dispatch-lookup'
import type { OrchestrationDb } from '../orchestration-db'
import type { DispatchContextRow } from '../orchestration-records'
import { currentRunCoordinatorOrcaSessionId } from '../runs/run-coordinator-orca-session'
import { exposeUtcTimestamp } from '../utc-timestamp'

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

export type ConsumedCoordinatorMessage = {
  id: string
  sequence: number
  threadId: string | null
  replyTo: string | null
  from: string
  createdAt: string
}

type CoordinatorMailSnapshot = {
  mailTaken: number
  latestCoordinatorSequence?: number
}

type RunMailCount = { mailbox: string; taken: number }
export type HeldRunMail = RunMailCount | RunMailCount[]

/** Only coordinator mail taken by this wake supersedes a pending finish. Unrelated Run mail
 *  leaves the worker's stop-time count in force. */
export function coordinatorMailAtStop(
  db: OrchestrationDb,
  dispatchId: string,
  stop: { reason: string; mailTaken?: number; heldRunMail?: HeldRunMail },
  waitingOn: readonly string[] = []
): { count: number; heldRunMail?: HeldRunMail } | 'woken' | undefined {
  if (stop.reason !== 'finished') {
    return undefined
  }
  const previous = stop.heldRunMail
  if (!previous && !waitingOn.length && stop.mailTaken !== undefined) {
    return { count: stop.mailTaken }
  }
  const mail = readCoordinatorMessages(db, dispatchId)
  const counts = new Map<string, number>()
  for (const { to } of mail) {
    if (to) {
      counts.set(to, (counts.get(to) ?? 0) + 1)
    }
  }
  // A later direct read cannot turn a previous Run's take into a wake for this finish.
  const held = Array.isArray(previous) ? previous : previous ? [previous] : []
  if (held.some(({ mailbox, taken }) => (counts.get(mailbox) ?? 0) > taken)) {
    return 'woken'
  }
  const count = stop.mailTaken ?? mail.length
  if (!waitingOn.length) {
    return { count }
  }
  if (
    held.length === waitingOn.length &&
    held.every(({ mailbox }, i) => mailbox === waitingOn[i])
  ) {
    return { count, heldRunMail: previous }
  }
  const next = waitingOn.map((mailbox) => ({ mailbox, taken: counts.get(mailbox) ?? 0 }))
  return { count, heldRunMail: next.length === 1 ? next[0] : next }
}

/** Captures both the consumed count and highest consumed sequence at stop time. */
export function readCoordinatorMailSnapshot(
  db: OrchestrationDb,
  dispatchId: string
): CoordinatorMailSnapshot {
  const messages = readCoordinatorMessages(db, dispatchId)
  const latest = messages.at(-1)
  return {
    mailTaken: messages.length,
    ...(latest ? { latestCoordinatorSequence: latest.sequence } : {})
  }
}

/** Resolves the latest coordinator message the worker had consumed when its turn stopped. */
export function latestConsumedCoordinatorMessage(
  db: OrchestrationDb,
  dispatchId: string,
  stop: { mailTaken?: number; latestCoordinatorSequence?: number }
): ConsumedCoordinatorMessage | undefined {
  if (stop.mailTaken === 0) {
    return undefined
  }
  const allConsumed = readCoordinatorMessages(db, dispatchId)
  const maxSeq = stop.latestCoordinatorSequence
  return maxSeq !== undefined
    ? allConsumed.findLast((message) => message.sequence <= maxSeq)
    : allConsumed.at(-1)
}

/** Excludes the worker's own heartbeats, helpers' reports and sibling broadcasts. */
function readCoordinatorMessages(
  db: OrchestrationDb,
  dispatchId: string
): (ConsumedCoordinatorMessage & { to: string | null })[] {
  // The Dispatch that started this one is its coordinator, so its worker's mail is from above.
  const workers = nonCreatorRunWorkers(db, dispatchId)
  const read = db.db
    .prepare(
      `SELECT id, sequence, thread_id, reply_to, from_handle, sender_pane_key, created_at, to_handle
         FROM messages WHERE to_handle = ? AND read = 1
       UNION ALL
       SELECT id, sequence, thread_id, reply_to, from_handle, sender_pane_key, created_at, to_handle
         FROM redirected_mail_takes t JOIN messages m ON m.id = t.message_id
        WHERE t.dispatch_id = ? AND taken_for_dispatch_id = t.dispatch_id
          AND to_handle = 'run:' || run_id AND read = 1
       ORDER BY sequence ASC`
    )
    .all(`dispatch:${dispatchId}`, dispatchId)
  return read.flatMap((message) => {
    const id = text(message.id)
    const from = text(message.from_handle) ?? ''
    const createdAt = text(message.created_at) ?? ''
    const sentAt = parseDispatchUtcMs(createdAt)
    // The same agent can coordinate before or after it works; only what it sent while working is a worker's.
    if (
      !id ||
      typeof message.sequence !== 'number' ||
      workers.some(
        (worker) =>
          sentAt >= worker.createdAt &&
          (Number.isNaN(worker.completedAt) || sentAt <= worker.completedAt) &&
          (from === `dispatch:${worker.id}` ||
            isDispatchAssignee(worker, from, text(message.sender_pane_key)))
      )
    ) {
      return []
    }
    return [
      {
        id,
        to: text(message.to_handle),
        sequence: message.sequence,
        threadId: text(message.thread_id),
        replyTo: text(message.reply_to),
        from,
        createdAt
      }
    ]
  })
}

export function coordinatorRecipients(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  latestFrom: string | undefined
): Set<string> {
  const recipients = new Set<string>([
    `run:${dispatch.run_id}`,
    dispatchReportMailbox(db, dispatch)
  ])
  const add = (address: string | null | undefined): void => {
    if (address) {
      recipients.add(address)
    }
  }
  add(latestFrom)
  if (dispatch.creator_dispatch_id) {
    add(`dispatch:${dispatch.creator_dispatch_id}`)
    const creator = db.dispatches.getDispatchContextById(dispatch.creator_dispatch_id)
    add(creator?.assignee_handle)
    add(
      creator?.assignee_orca_session_id &&
        formatOrcaSessionAddress(creator.assignee_orca_session_id)
    )
  }
  add(dispatch.creator_handle)
  add(
    dispatch.creator_orca_session_id && formatOrcaSessionAddress(dispatch.creator_orca_session_id)
  )
  const run = db.runs.getRun(dispatch.run_id)
  add(run?.coordinator_handle)
  const coordinatorSession = run ? currentRunCoordinatorOrcaSessionId(run) : null
  add(coordinatorSession && formatOrcaSessionAddress(coordinatorSession))
  const workers = nonCreatorRunWorkers(db, dispatch.id)
  for (const row of db.db
    .prepare('SELECT terminal_handle FROM run_coordinator_handles WHERE run_id = ?')
    .all(dispatch.run_id)) {
    const handle = text(row.terminal_handle)
    if (
      handle &&
      !workers.some(
        (worker) => Number.isNaN(worker.completedAt) && worker.assignee_handle === handle
      )
    ) {
      recipients.add(handle)
    }
  }
  return recipients
}

/** Whether mail to `to` reaches this Dispatch's coordinator: a recipient, or another Run whose current
 *  coordinator is one. Live workers of this Run are not its coordinator, as in `coordinatorRecipients`. */
export function coordinatorReach(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  recipients: ReadonlySet<string>
): (to: string) => boolean {
  const byRun = new Map<string, boolean>()
  const liveWorkers = new Set(
    nonCreatorRunWorkers(db, dispatch.id).flatMap((worker) => {
      if (!Number.isNaN(worker.completedAt)) {
        return []
      }
      const session = worker.assignee_orca_session_id
      return session && isOrcaSessionId(session)
        ? [worker.assignee_handle, formatOrcaSessionAddress(session)]
        : [worker.assignee_handle]
    })
  )
  const reachesRun = (runId: string): boolean => {
    const run = db.runs.getRun(runId)
    if (!run) {
      return false
    }
    const session = currentRunCoordinatorOrcaSessionId(run)
    return [run.coordinator_handle, session && formatOrcaSessionAddress(session)].some(
      (handle) => !!handle && !liveWorkers.has(handle) && recipients.has(handle)
    )
  }
  return (to) => {
    if (recipients.has(to)) {
      return true
    }
    if (!to.startsWith('run:')) {
      return false
    }
    const runId = to.slice('run:'.length)
    let reaches = byRun.get(runId)
    if (reaches === undefined) {
      reaches = reachesRun(runId)
      byRun.set(runId, reaches)
    }
    return reaches
  }
}

function nonCreatorRunWorkers(db: OrchestrationDb, dispatchId: string) {
  return db.db
    .prepare(
      `SELECT d.id, d.assignee_handle, d.assignee_pane_key, d.assignee_orca_session_id, d.created_at, d.completed_at
         FROM dispatch_contexts d JOIN dispatch_contexts own ON own.id = ?
        WHERE d.run_id = own.run_id AND d.id IS NOT own.creator_dispatch_id`
    )
    .all(dispatchId)
    .flatMap((row) => {
      const id = text(row.id)
      const handle = text(row.assignee_handle)
      return id && handle
        ? [
            {
              id,
              assignee_handle: handle,
              assignee_pane_key: text(row.assignee_pane_key),
              assignee_orca_session_id: text(row.assignee_orca_session_id),
              createdAt: parseDispatchUtcMs(text(row.created_at)),
              completedAt: Date.parse(text(row.completed_at) ?? '')
            }
          ]
        : []
    })
}

export function parseDispatchUtcMs(raw: string | null): number {
  return Date.parse(exposeUtcTimestamp(raw) ?? '')
}
