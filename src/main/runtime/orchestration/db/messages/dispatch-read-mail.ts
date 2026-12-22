import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { ORCHESTRATION_CONTRACT_VERSION as CURRENT_CONTRACT_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { dispatchReportMailbox } from '../../workers/reports/dispatch-report-mailbox'
import type { OrchestrationCoordinatorKey } from '../../addressing/orchestration-caller-identity'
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

/** How much mail from above (its coordinator, or Orca for it) the worker has consumed, in any order.
 *  Mail a worker of the Run sent while its Dispatch was open (this worker's own heartbeats, its helpers'
 *  reports, a sibling's broadcast) does not count, nor does mail it has not taken yet. */
export function readCoordinatorMailCount(db: OrchestrationDb, dispatchId: string): number {
  return readCoordinatorMessages(db, dispatchId).length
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

type DispatchWorker = {
  id: string
  assignee_handle: string
  assignee_pane_key: string | null
  assignee_orca_session_id: string | null
  createdAt: number
  completedAt: number
}

type CoordinatorMailbox = { address: string; workers: DispatchWorker[] }

function readCoordinatorMessages(
  db: OrchestrationDb,
  dispatchId: string
): ConsumedCoordinatorMessage[] {
  const mailboxes = coordinatorMailboxes(db, dispatchId)
  const workersByMailbox = new Map(mailboxes.map(({ address, workers }) => [address, workers]))
  const read = db.db
    .prepare(
      `SELECT id, sequence, thread_id, reply_to, from_handle, sender_pane_key, to_handle, created_at
         FROM messages WHERE to_handle IN (${mailboxes.map(() => '?').join(', ')}) AND read = 1
         ORDER BY sequence ASC`
    )
    .all(...mailboxes.map(({ address }) => address))
  return read.flatMap((message) => {
    const id = text(message.id)
    const from = text(message.from_handle) ?? ''
    const createdAt = text(message.created_at) ?? ''
    const sentAt = parseDispatchUtcMs(createdAt)
    const workers = workersByMailbox.get(text(message.to_handle) ?? '') ?? []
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
        sequence: message.sequence,
        threadId: text(message.thread_id),
        replyTo: text(message.reply_to),
        from,
        createdAt
      }
    ]
  })
}

/** The Dispatch mailbox, plus the mailbox of every Run its assignee coordinates where redirects land. */
function coordinatorMailboxes(db: OrchestrationDb, dispatchId: string): CoordinatorMailbox[] {
  // The Dispatch that started this one is its coordinator, so its worker's mail is from above.
  const workers = nonCreatorRunWorkers(db, dispatchId)
  const mailboxes: CoordinatorMailbox[] = [{ address: `dispatch:${dispatchId}`, workers }]
  const dispatch = db.getDispatchContextById(dispatchId)
  if (
    !dispatch ||
    dispatch.contract_version !== CURRENT_CONTRACT_VERSION ||
    db.getFederatedDispatch(dispatch.id)
  ) {
    return mailboxes
  }
  const key = dispatchCoordinatorKey(dispatch)
  if (!key) {
    return mailboxes
  }
  for (const run of db.runsBoundToCoordinator(key)) {
    if (run.id !== dispatch.run_id) {
      mailboxes.push({
        address: `run:${run.id}`,
        workers: [...workers, ...runWorkers(db, run.id)]
      })
    }
  }
  return mailboxes
}

function dispatchCoordinatorKey(
  dispatch: DispatchContextRow
): OrchestrationCoordinatorKey | undefined {
  if (dispatch.assignee_orca_session_id !== null) {
    return {
      terminalHandle: dispatch.assignee_handle,
      paneKey: null,
      orcaSessionId: dispatch.assignee_orca_session_id
    }
  }
  if (dispatch.assignee_handle === null || dispatch.assignee_pane_key === null) {
    return undefined
  }
  return {
    terminalHandle: dispatch.assignee_handle,
    paneKey: dispatch.assignee_pane_key,
    orcaSessionId: null
  }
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
    const creator = db.getDispatchContextById(dispatch.creator_dispatch_id)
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
  const run = db.getRun(dispatch.run_id)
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
    const run = db.getRun(runId)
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

function nonCreatorRunWorkers(db: OrchestrationDb, dispatchId: string): DispatchWorker[] {
  return parseDispatchWorkers(
    db.db
      .prepare(
        `SELECT d.id, d.assignee_handle, d.assignee_pane_key, d.assignee_orca_session_id, d.created_at, d.completed_at
           FROM dispatch_contexts d JOIN dispatch_contexts own ON own.id = ?
          WHERE d.run_id = own.run_id AND d.id IS NOT own.creator_dispatch_id`
      )
      .all(dispatchId)
  )
}

function runWorkers(db: OrchestrationDb, runId: string): DispatchWorker[] {
  return parseDispatchWorkers(
    db.db
      .prepare(
        `SELECT id, assignee_handle, assignee_pane_key, assignee_orca_session_id, created_at, completed_at
           FROM dispatch_contexts WHERE run_id = ?`
      )
      .all(runId)
  )
}

function parseDispatchWorkers(rows: Record<string, unknown>[]): DispatchWorker[] {
  return rows.flatMap((row) => {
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
