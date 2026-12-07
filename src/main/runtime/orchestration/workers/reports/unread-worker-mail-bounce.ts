import { createHash } from 'node:crypto'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { dispatchReportMailbox } from './dispatch-report-mailbox'
import { escalateWorkerFailure } from './worker-failure-escalation'

/** Non-lifecycle message types queued for a worker whose silent loss warrants a bounce notice. */
const BOUNCEABLE_TYPES = ['status', 'dispatch', 'handoff', 'question', 'merge_ready'] as const
const BOUNCEABLE_SQL = "('status', 'dispatch', 'handoff', 'question', 'merge_ready')"
const TYPE_INDEX = 'INDEXED BY idx_messages_unread_current_inbox_type'
const CURRENT_UNREAD = "to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery'"
const SQL_PK_UNREAD = `SELECT 1 FROM messages WHERE id = ? AND read = 0 AND delivery_contract = 'current_delivery' AND type IN ${BOUNCEABLE_SQL}`
const SQL_OLDEST = `SELECT id, sequence, subject FROM messages ${TYPE_INDEX} WHERE ${CURRENT_UNREAD} AND type = ? ORDER BY sequence ASC LIMIT 1`
const SQL_LATEST = `SELECT id, sequence, subject FROM messages ${TYPE_INDEX} WHERE ${CURRENT_UNREAD} AND type = ? ORDER BY sequence DESC LIMIT 1`
const SQL_COUNT = `SELECT COUNT(*) AS count FROM messages ${TYPE_INDEX} WHERE ${CURRENT_UNREAD} AND type IN ${BOUNCEABLE_SQL}`
const SQL_ACTIVE = `SELECT d.id AS dispatchId FROM dispatch_contexts d WHERE d.status IN ('pending', 'dispatched') AND NOT EXISTS (SELECT 1 FROM federated_dispatches f WHERE f.dispatch_id = d.id)`
const BOUNCE_SUBJECT = {
  stopped: 'Mail did not reach the stopped worker',
  ended: 'Mail did not reach the ended worker',
  held: 'Queued mail has not reached the worker'
} as const

export const STRANDED_WORKER_MAIL_BOUNCE_MS = 5 * 60_000
export type UnreadWorkerMailBounceKind = keyof typeof BOUNCE_SUBJECT
export type StrandedWorkerMailRuntime = {
  notifyMessageArrived?: (handle: string, messageType: string) => void
  getOrchestrationDb?: () => OrchestrationDb
}
type BoundaryRow = { id: string; sequence: number; subject: string }
type SqlStmt = ReturnType<OrchestrationDb['db']['prepare']>

const isMessageUnreadBounceable = (db: OrchestrationDb, id: string): boolean =>
  db.db.prepare(SQL_PK_UNREAD).get(id) !== undefined

const pickBoundary = (stmt: SqlStmt, h: string, latest: boolean): BoundaryRow | null =>
  BOUNCEABLE_TYPES.reduce<BoundaryRow | null>((best, type) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow projection selects id, sequence, subject.
    const row = stmt.get(h, type) as BoundaryRow | undefined
    return row && (!best || (latest ? row.sequence > best.sequence : row.sequence < best.sequence))
      ? row
      : best
  }, null)

const readOldestUnreadBounceableId = (db: OrchestrationDb, id: string): string | null =>
  pickBoundary(db.db.prepare(SQL_OLDEST), `dispatch:${id}`, false)?.id ?? null

export function listActiveDispatchesWithUnreadMail(db: OrchestrationDb) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow projection selects dispatchId.
  const rows = db.db.prepare(SQL_ACTIVE).all() as { dispatchId: string }[]
  const stmt = rows.length > 0 ? db.db.prepare(SQL_OLDEST) : null
  return rows.flatMap(({ dispatchId }) => {
    const oldest = stmt ? pickBoundary(stmt, `dispatch:${dispatchId}`, false) : null
    return oldest ? [{ dispatchId, messageId: oldest.id }] : []
  })
}

/** Tells a worker's coordinator once per unread batch when queued mail never reached the worker. */
export function bounceUnreadWorkerMail(
  db: OrchestrationDb,
  dispatchId: string,
  reason: string,
  notify: (handle: string, messageType: string) => void,
  kind: UnreadWorkerMailBounceKind
): boolean {
  const dispatch = db.getDispatchContextById(dispatchId)
  if (!dispatch) {
    return false
  }
  const h = `dispatch:${dispatchId}`
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow projection selects count.
  const count = (db.db.prepare(SQL_COUNT).get(h) as { count: number } | undefined)?.count ?? 0
  const latest = count > 0 ? pickBoundary(db.db.prepare(SQL_LATEST), h, true) : null
  if (!latest) {
    return false
  }
  const key = JSON.stringify([dispatchId, kind, latest.id])
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 24)
  const label = `${count} queued message${count === 1 ? '' : 's'} (latest: "${latest.subject}")`
  const describe = (task: string) => ({
    subject: BOUNCE_SUBJECT[kind],
    body:
      kind === 'stopped'
        ? `The worker of ${task} stopped before reading ${label}. The mail is kept for your next send to dispatch:${dispatchId}.`
        : kind === 'ended'
          ? `The worker of ${task} ended (${reason}) before reading ${label}. Review or resend to a replacement worker.`
          : `${label} for the worker of ${task} ${count === 1 ? 'is' : 'are'} still unread: ${reason} Check or stop the worker (\`orchestration worker-stop --dispatch ${dispatchId}\`), or wait if recovery is expected.`
  })
  const opts = {
    id: `msg_undelivered_${hash}`,
    from: h,
    mailbox: () => dispatchReportMailbox(db, dispatch),
    describe,
    payload: { dispatchId, kind, reason, unreadCount: count, latestMessageId: latest.id }
  }
  return escalateWorkerFailure(db, dispatch, opts, notify) !== null
}

export function bounceStoppedWorkerUnreadMail(
  rt: { notifyMessageArrived: (h: string, t: string) => void },
  db: OrchestrationDb,
  id: string
): boolean {
  const notify = (h: string, t: string) => rt.notifyMessageArrived(h, t)
  return bounceUnreadWorkerMail(db, id, 'worker was stopped', notify, 'stopped')
}

type HeldCheckResult = { description: string; scheduledUsageLimit?: boolean } | null
type StrandedMailCheck = {
  getDb: () => OrchestrationDb | null
  dispatchId: string
  messageId?: string
  readHold: (db: OrchestrationDb) => Promise<HeldCheckResult>
  notify: (handle: string, messageType: string) => void
}
type MonitorEntry = { timer: ReturnType<typeof setTimeout>; oldestId: string }

const isDispatchOpen = (db: OrchestrationDb | null, id: string): boolean => {
  const s = db?.getDispatchContextById(id)?.status
  return s === 'pending' || s === 'dispatched'
}

/** Per-runtime bounded monitor: one unref'd timer per held active Dispatch; O(1) primary-key batch tracking and disposal fencing. */
export class StrandedWorkerMailMonitor {
  private readonly timers = new Map<string, MonitorEntry>()
  private generation = 0
  constructor(private readonly delayMs = STRANDED_WORKER_MAIL_BOUNCE_MS) {}

  arm(check: StrandedMailCheck, retry = true): void {
    const db = check.getDb()
    if (!db) {
      return
    }
    const existing = this.timers.get(check.dispatchId)
    if (existing) {
      if (isMessageUnreadBounceable(db, existing.oldestId)) {
        return
      }
      clearTimeout(existing.timer)
      this.timers.delete(check.dispatchId)
    }
    const oldestId = check.messageId
      ? isMessageUnreadBounceable(db, check.messageId)
        ? check.messageId
        : null
      : readOldestUnreadBounceableId(db, check.dispatchId)
    if (!oldestId) {
      return
    }
    const gen = this.generation
    const timer = setTimeout(() => {
      if (this.timers.get(check.dispatchId)?.timer === timer) {
        this.timers.delete(check.dispatchId)
      }
      void this.fire(check, gen, oldestId, retry).catch((e: unknown) =>
        console.warn('[orchestration] stranded worker mail check failed', check.dispatchId, e)
      )
    }, this.delayMs)
    timer.unref?.()
    this.timers.set(check.dispatchId, { timer, oldestId })
  }

  retire(getDb: () => OrchestrationDb | null, dispatchId: string | null): void {
    const db = this.timers.size > 0 ? getDb() : null
    for (const id of dispatchId === null ? [...this.timers.keys()] : [dispatchId]) {
      const entry = this.timers.get(id)
      if (entry && !isDispatchOpen(db, id)) {
        clearTimeout(entry.timer)
        this.timers.delete(id)
      }
    }
  }

  dispose(): void {
    this.generation += 1
    this.timers.forEach(({ timer }) => clearTimeout(timer))
    this.timers.clear()
  }

  private isLiveBatch(
    db: OrchestrationDb | null,
    check: StrandedMailCheck,
    gen: number,
    oldestId: string
  ): db is OrchestrationDb {
    if (this.generation !== gen || !db || !isDispatchOpen(db, check.dispatchId)) {
      return false
    }
    if (isMessageUnreadBounceable(db, oldestId)) {
      return true
    }
    const nextId = readOldestUnreadBounceableId(db, check.dispatchId)
    if (nextId) {
      this.arm({ ...check, messageId: nextId })
    }
    return false
  }

  private async fire(check: StrandedMailCheck, gen: number, oldestId: string, retry: boolean) {
    const db = check.getDb()
    if (!this.isLiveBatch(db, check, gen, oldestId)) {
      return
    }
    const hold = await check.readHold(db).catch((e: unknown) => {
      console.warn('[orchestration] stranded worker mail hold read failed', check.dispatchId, e)
      return 'error' as const
    })
    if (check.getDb() !== db || !this.isLiveBatch(db, check, gen, oldestId)) {
      return
    }
    if (hold === 'error') {
      if (retry) {
        this.arm({ ...check, messageId: oldestId }, false)
      }
      return
    }
    if (hold && !hold.scheduledUsageLimit) {
      bounceUnreadWorkerMail(db, check.dispatchId, hold.description, check.notify, 'held')
    }
  }
}

const monitors = new WeakMap<StrandedWorkerMailRuntime, StrandedWorkerMailMonitor>()
export const retireStrandedWorkerMailMonitor = (
  r: StrandedWorkerMailRuntime,
  getDb: () => OrchestrationDb | null,
  id: string | null
): void => monitors.get(r)?.retire(getDb, id)
export const disposeStrandedWorkerMailMonitor = (r: StrandedWorkerMailRuntime): void =>
  monitors.get(r)?.dispose()

export function armStrandedDispatchMail(
  runtime: StrandedWorkerMailRuntime,
  db: OrchestrationDb,
  recipient: string,
  readCurrentHold: (currentDb: OrchestrationDb) => Promise<HeldCheckResult>,
  messageId?: string
): void {
  if (!recipient.startsWith('dispatch:') || !runtime.notifyMessageArrived) {
    return
  }
  const monitor = monitors.get(runtime) ?? new StrandedWorkerMailMonitor()
  monitors.set(runtime, monitor)
  monitor.arm({
    getDb: () => (runtime.getOrchestrationDb ? runtime.getOrchestrationDb() : db),
    dispatchId: recipient.slice(9),
    messageId,
    readHold: readCurrentHold,
    notify: (h, t) => runtime.notifyMessageArrived?.(h, t)
  })
}
