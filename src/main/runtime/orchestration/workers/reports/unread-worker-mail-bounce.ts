import { createHash } from 'node:crypto'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { dispatchReportMailbox } from './dispatch-report-mailbox'
import { escalateWorkerFailure } from './worker-failure-escalation'

/** Non-lifecycle message types queued for a worker whose silent loss warrants a bounce notice. */
const BOUNCEABLE_TYPES_SQL = "('status', 'dispatch', 'handoff', 'question', 'merge_ready')"
const UNREAD_BOUNCEABLE_WHERE = `to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery' AND type IN ${BOUNCEABLE_TYPES_SQL}`

export const STRANDED_WORKER_MAIL_BOUNCE_MS = 5 * 60_000

export type UnreadWorkerMailBounceKind = 'stopped' | 'ended' | 'held'

type UnreadBounceSummary = { count: number; latestId: string; latestSubject: string }

function hasUnreadBounceableMail(db: OrchestrationDb, dispatchId: string): boolean {
  const stmt = db.db.prepare(`SELECT 1 FROM messages WHERE ${UNREAD_BOUNCEABLE_WHERE} LIMIT 1`)
  return stmt.get(`dispatch:${dispatchId}`) !== undefined
}

/** Narrow O(1)-memory projection: reads only count + latest (id, subject), never message bodies or payloads. */
function readUnreadBounceSummary(
  db: OrchestrationDb,
  dispatchId: string
): UnreadBounceSummary | null {
  const handle = `dispatch:${dispatchId}`
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow projection selects count, id, subject.
  const row = db.db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM messages WHERE ${UNREAD_BOUNCEABLE_WHERE}) AS count, id AS latestId, subject AS latestSubject FROM messages WHERE ${UNREAD_BOUNCEABLE_WHERE} ORDER BY sequence DESC LIMIT 1`
    )
    .get(handle, handle) as UnreadBounceSummary | undefined
  return row && row.count > 0 ? row : null
}

/** Open local Dispatches that still have unread bounceable mail, for startup re-arming. */
export function listActiveDispatchesWithUnreadMail(db: OrchestrationDb): string[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: projection selects dispatch id.
  const rows = db.db
    .prepare(
      `SELECT d.id FROM dispatch_contexts d WHERE d.status IN ('pending', 'dispatched') AND NOT EXISTS (SELECT 1 FROM federated_dispatches f WHERE f.dispatch_id = d.id) AND EXISTS (SELECT 1 FROM messages m WHERE m.to_handle = 'dispatch:' || d.id AND m.read = 0 AND m.delivery_contract = 'current_delivery' AND m.type IN ${BOUNCEABLE_TYPES_SQL})`
    )
    .all() as { id: string }[]
  return rows.map((row) => row.id)
}

/** Tells a worker's coordinator once per unread batch when queued mail never reached the worker. */
export function bounceUnreadWorkerMail(
  db: OrchestrationDb,
  dispatchId: string,
  reason: string,
  notify: (handle: string, messageType: string) => void,
  options: { kind: UnreadWorkerMailBounceKind }
): boolean {
  const dispatch = db.getDispatchContextById(dispatchId)
  const summary = dispatch ? readUnreadBounceSummary(db, dispatchId) : null
  if (!dispatch || !summary) {
    return false
  }
  const id = `msg_undelivered_${createHash('sha256')
    .update(JSON.stringify([dispatchId, options.kind, summary.latestId]))
    .digest('hex')
    .slice(0, 24)}`
  const label = `${summary.count} queued message${summary.count === 1 ? '' : 's'} (latest: "${summary.latestSubject}")`
  const describe = (task: string) =>
    ({
      stopped: {
        subject: 'Mail did not reach the stopped worker',
        body: `The worker of ${task} stopped before reading ${label}. The mail is kept for your next send to dispatch:${dispatchId}.`
      },
      ended: {
        subject: 'Mail did not reach the ended worker',
        body: `The worker of ${task} ended (${reason}) before reading ${label}. Review or resend to a replacement worker.`
      },
      held: {
        subject: 'Queued mail has not reached the worker',
        body: `${label} for the worker of ${task} ${summary.count === 1 ? 'is' : 'are'} still unread: ${reason} Check or stop the worker (\`orchestration worker-stop --dispatch ${dispatchId}\`), or wait if recovery is expected.`
      }
    })[options.kind]
  const payload = {
    dispatchId,
    kind: options.kind,
    reason,
    unreadCount: summary.count,
    latestMessageId: summary.latestId
  }
  const mailbox = () => dispatchReportMailbox(db, dispatch)
  return (
    escalateWorkerFailure(
      db,
      dispatch,
      { id, from: `dispatch:${dispatchId}`, mailbox, describe, payload },
      notify
    ) !== null
  )
}

export const bounceStoppedWorkerUnreadMail = (
  runtime: { notifyMessageArrived: (handle: string, messageType: string) => void },
  db: OrchestrationDb,
  dispatchId: string
): boolean =>
  bounceUnreadWorkerMail(
    db,
    dispatchId,
    'worker was stopped',
    (h, t) => runtime.notifyMessageArrived(h, t),
    { kind: 'stopped' }
  )

type HeldCheckResult = { description: string; scheduledUsageLimit?: boolean } | null

type StrandedMailCheck = {
  getDb: () => OrchestrationDb | null
  dispatchId: string
  readHold: (db: OrchestrationDb) => Promise<HeldCheckResult>
  notify: (handle: string, messageType: string) => void
}

function isDispatchOpen(db: OrchestrationDb | null, dispatchId: string): boolean {
  const status = db?.getDispatchContextById(dispatchId)?.status
  return status === 'pending' || status === 'dispatched'
}

/** Per-runtime bounded monitor: one unref'd timer per held active Dispatch; preserves earliest deadline and fences disposal. */
export class StrandedWorkerMailMonitor {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private generation = 0

  constructor(private readonly delayMs = STRANDED_WORKER_MAIL_BOUNCE_MS) {}

  arm(check: StrandedMailCheck): void {
    // Keep the earliest deadline so continued traffic cannot starve the bounce.
    if (this.timers.has(check.dispatchId)) {
      return
    }
    const gen = this.generation
    const timer = setTimeout(() => {
      if (this.timers.get(check.dispatchId) === timer) {
        this.timers.delete(check.dispatchId)
      }
      void this.fire(check, gen).catch((error: unknown) => {
        console.warn('[orchestration] stranded worker mail check failed', check.dispatchId, error)
      })
    }, this.delayMs)
    timer.unref?.()
    this.timers.set(check.dispatchId, timer)
  }

  retire(getDb: () => OrchestrationDb | null, dispatchId: string | null): void {
    if (this.timers.size === 0) {
      return
    }
    const db = getDb()
    for (const id of dispatchId === null ? [...this.timers.keys()] : [dispatchId]) {
      const timer = this.timers.get(id)
      if (timer && !isDispatchOpen(db, id)) {
        clearTimeout(timer)
        this.timers.delete(id)
      }
    }
  }

  dispose(): void {
    this.generation += 1
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
  }

  private async fire(check: StrandedMailCheck, gen: number): Promise<void> {
    const db = check.getDb()
    if (
      this.generation !== gen ||
      !db ||
      !isDispatchOpen(db, check.dispatchId) ||
      !hasUnreadBounceableMail(db, check.dispatchId)
    ) {
      return
    }
    const hold = await check.readHold(db)
    if (
      !hold ||
      hold.scheduledUsageLimit ||
      this.generation !== gen ||
      check.getDb() !== db ||
      !isDispatchOpen(db, check.dispatchId)
    ) {
      return
    }
    bounceUnreadWorkerMail(db, check.dispatchId, hold.description, check.notify, { kind: 'held' })
  }
}

const monitorsByRuntime = new WeakMap<object, StrandedWorkerMailMonitor>()

export function retireStrandedWorkerMailMonitor(
  runtime: object,
  getDb: () => OrchestrationDb | null,
  dispatchId: string | null
): void {
  monitorsByRuntime.get(runtime)?.retire(getDb, dispatchId)
}

export function disposeStrandedWorkerMailMonitor(runtime: object): void {
  monitorsByRuntime.get(runtime)?.dispose()
}

export function armStrandedDispatchMail(
  runtime: {
    notifyMessageArrived?: (h: string, t: string) => void
    getOrchestrationDb?: () => OrchestrationDb
  },
  db: OrchestrationDb,
  recipient: string,
  readCurrentHold: (currentDb: OrchestrationDb) => Promise<HeldCheckResult>
): void {
  if (!recipient.startsWith('dispatch:') || !runtime.notifyMessageArrived) {
    return
  }
  const monitor = monitorsByRuntime.get(runtime) ?? new StrandedWorkerMailMonitor()
  monitorsByRuntime.set(runtime, monitor)
  monitor.arm({
    getDb: () => (runtime.getOrchestrationDb ? runtime.getOrchestrationDb() : db),
    dispatchId: recipient.slice(9),
    readHold: (currentDb) => readCurrentHold(currentDb).catch(() => null),
    notify: (handle, type) => runtime.notifyMessageArrived?.(handle, type)
  })
}
