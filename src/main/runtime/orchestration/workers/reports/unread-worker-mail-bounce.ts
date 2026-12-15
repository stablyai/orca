import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredWorkerSessionForgotten } from '../../terminal-authority/structured-sessions/structured-worker-session-forgotten'
import { structuredWorkerProcessIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
import { FOLLOW_UP_MESSAGE_TYPES } from '../../db/dispatch-context/worker-follow-up-plan'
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
type HeldCheckResult = { description: string; scheduledUsageLimit?: boolean } | null
type HoldReader = (db: OrchestrationDb, signal: AbortSignal) => Promise<HeldCheckResult>
type NotifyFn = (handle: string, messageType: string) => void
type StrandedMailCheck = {
  getDb: () => OrchestrationDb | null
  dispatchId: string
  messageId?: string
  readHold: HoldReader
  notify: NotifyFn
}
type Entry = {
  timer: ReturnType<typeof setTimeout> | null
  abort: AbortController | null
  oldestId: string
  gen: number
}

const isUnread = (db: OrchestrationDb, id: string) =>
  db.db.prepare(SQL_PK_UNREAD).get(id) !== undefined
const pickBoundary = (stmt: SqlStmt, h: string, latest: boolean): BoundaryRow | null =>
  BOUNCEABLE_TYPES.reduce<BoundaryRow | null>((best, type) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow projection selects id, sequence, subject.
    const row = stmt.get(h, type) as BoundaryRow | undefined
    return row && (!best || (latest ? row.sequence > best.sequence : row.sequence < best.sequence))
      ? row
      : best
  }, null)
const oldestUnreadId = (db: OrchestrationDb, id: string) =>
  pickBoundary(db.db.prepare(SQL_OLDEST), `dispatch:${id}`, false)?.id ?? null
const isOpen = (db: OrchestrationDb | null, id: string) => {
  const s = db?.getDispatchContextById(id)?.status
  return s === 'pending' || s === 'dispatched'
}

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
  notify: NotifyFn,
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
  const hash = createHash('sha256')
    .update(JSON.stringify([dispatchId, kind, latest.id]))
    .digest('hex')
    .slice(0, 24)
  const label = `${count} queued message${count === 1 ? '' : 's'} (latest: "${latest.subject}")`
  const bodyFor = (task: string) =>
    kind === 'stopped'
      ? `The worker of ${task} stopped before reading ${label}. The mail is kept for your next send to dispatch:${dispatchId}.`
      : kind === 'ended'
        ? `The worker of ${task} ended (${reason}) before reading ${label}. Review or resend to a replacement worker.`
        : `${label} for the worker of ${task} ${count === 1 ? 'is' : 'are'} still unread: ${reason} Check or stop the worker (\`orchestration worker-stop --dispatch ${dispatchId}\`), or wait if recovery is expected.`
  const opts = {
    id: `msg_undelivered_${hash}`,
    from: h,
    mailbox: () => dispatchReportMailbox(db, dispatch),
    describe: (task: string) => ({ subject: BOUNCE_SUBJECT[kind], body: bodyFor(task) }),
    payload: { dispatchId, kind, reason, unreadCount: count, latestMessageId: latest.id }
  }
  return escalateWorkerFailure(db, dispatch, opts, notify) !== null
}

export async function bounceRestoredStoppedMail(
  rt: StrandedWorkerMailRuntime & { notifyMessageArrived: NotifyFn },
  db: OrchestrationDb,
  dispatchId: string
) {
  const session = db.getDispatchContextById(dispatchId)?.assignee_orca_session_id
  if (
    session &&
    (getStructuredAgentSessionHost()?.deps.store.deletedChats?.hasSession(session) ||
      (await structuredWorkerSessionForgotten(structuredWorkerProcessIncarnation(session)))) &&
    db
      .getUnreadMessages(`dispatch:${dispatchId}`, [...FOLLOW_UP_MESSAGE_TYPES])
      .every(
        (m) =>
          m.delivered_at && !m.pointer_enter_pending && !db.getStructuredMailSend(m.to_handle, m.id)
      )
  ) {
    return
  }
  bounceStoppedWorkerUnreadMail(rt, db, dispatchId)
}

export const bounceStoppedWorkerUnreadMail = (
  rt: { notifyMessageArrived: NotifyFn },
  db: OrchestrationDb,
  id: string
): boolean =>
  bounceUnreadWorkerMail(
    db,
    id,
    'worker was stopped',
    (h, t) => rt.notifyMessageArrived(h, t),
    'stopped'
  )

/** Per-runtime bounded monitor: one unref'd timer/in-flight check per held active Dispatch with abort cancellation. */
export class StrandedWorkerMailMonitor {
  private readonly entries = new Map<string, Entry>()
  private generation = 0
  constructor(private readonly delayMs = STRANDED_WORKER_MAIL_BOUNCE_MS) {}

  arm(check: StrandedMailCheck, retry = true): void {
    const db = check.getDb()
    const existing = db ? this.entries.get(check.dispatchId) : undefined
    if (!db || (existing && isUnread(db, existing.oldestId))) {
      return
    }
    if (existing) {
      this.drop(check.dispatchId)
    }
    const oldestId = check.messageId
      ? isUnread(db, check.messageId)
        ? check.messageId
        : null
      : oldestUnreadId(db, check.dispatchId)
    if (!oldestId) {
      return
    }
    const entry: Entry = { timer: null, abort: null, oldestId, gen: this.generation }
    entry.timer = setTimeout(() => {
      if (this.entries.get(check.dispatchId) === entry) {
        entry.timer = null
        entry.abort = new AbortController()
        void this.fire(entry, check, retry).catch((e: unknown) =>
          console.warn('[orchestration] stranded worker mail check failed', check.dispatchId, e)
        )
      }
    }, this.delayMs)
    entry.timer.unref?.()
    this.entries.set(check.dispatchId, entry)
  }

  retire(getDb: () => OrchestrationDb | null, dispatchId: string | null): void {
    const db = this.entries.size > 0 ? getDb() : null
    for (const id of dispatchId === null ? [...this.entries.keys()] : [dispatchId]) {
      if (this.entries.has(id) && !isOpen(db, id)) {
        this.drop(id)
      }
    }
  }

  dispose(): void {
    this.generation += 1
    this.entries.forEach((entry) => {
      if (entry.timer) {
        clearTimeout(entry.timer)
      }
      entry.abort?.abort()
    })
    this.entries.clear()
  }

  private drop(id: string): void {
    const entry = this.entries.get(id)
    if (entry) {
      if (entry.timer) {
        clearTimeout(entry.timer)
      }
      entry.abort?.abort()
      this.entries.delete(id)
    }
  }

  private release(id: string, entry: Entry): void {
    if (this.entries.get(id) === entry) {
      this.entries.delete(id)
    }
  }

  private liveBatch(
    db: OrchestrationDb | null,
    check: StrandedMailCheck,
    entry: Entry
  ): db is OrchestrationDb {
    if (
      entry.abort?.signal.aborted ||
      this.generation !== entry.gen ||
      !db ||
      !isOpen(db, check.dispatchId)
    ) {
      return false
    }
    if (isUnread(db, entry.oldestId)) {
      return true
    }
    const nextId = oldestUnreadId(db, check.dispatchId)
    if (nextId) {
      this.release(check.dispatchId, entry)
      this.arm({ ...check, messageId: nextId })
    }
    return false
  }

  private async fire(entry: Entry, check: StrandedMailCheck, retry: boolean) {
    try {
      const db = check.getDb()
      if (!this.liveBatch(db, check, entry)) {
        return
      }
      const signal = entry.abort!.signal
      const hold = await check.readHold(db, signal).catch((e: unknown) => {
        if (!signal.aborted) {
          console.warn('[orchestration] stranded worker mail hold read failed', check.dispatchId, e)
        }
        return 'error' as const
      })
      if (signal.aborted || check.getDb() !== db || !this.liveBatch(db, check, entry)) {
        return
      }
      if (hold === 'error') {
        this.release(check.dispatchId, entry)
        if (retry) {
          this.arm({ ...check, messageId: entry.oldestId }, false)
        }
      } else if (hold && !hold.scheduledUsageLimit) {
        bounceUnreadWorkerMail(db, check.dispatchId, hold.description, check.notify, 'held')
      }
    } finally {
      this.release(check.dispatchId, entry)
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
  readHold: HoldReader,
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
    readHold,
    notify: (h, t) => runtime.notifyMessageArrived?.(h, t)
  })
}
