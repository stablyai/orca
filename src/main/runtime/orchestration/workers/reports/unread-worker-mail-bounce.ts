import { createHash } from 'node:crypto'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageType } from '../../db/orchestration-records'
import { dispatchReportMailbox } from './dispatch-report-mailbox'
import { escalateWorkerFailure } from './worker-failure-escalation'

/** Non-lifecycle message types queued for a worker whose silent loss warrants a bounce notice. */
const BOUNCEABLE_WORKER_MAIL_TYPES: MessageType[] = [
  'status',
  'dispatch',
  'handoff',
  'question',
  'merge_ready'
]

export const STRANDED_WORKER_MAIL_BOUNCE_MS = 5 * 60_000

export type UnreadWorkerMailBounceKind = 'stopped' | 'ended' | 'held'

/** Tells a worker's coordinator once per unread batch when queued mail never reached the worker. */
export function bounceUnreadWorkerMail(
  db: OrchestrationDb,
  dispatchId: string,
  reason: string,
  notify: (handle: string, messageType: string) => void,
  options: { kind: UnreadWorkerMailBounceKind }
): boolean {
  const dispatch = db.getDispatchContextById(dispatchId)
  if (!dispatch) {
    return false
  }
  const unread = db.getUnreadMessages(`dispatch:${dispatchId}`, BOUNCEABLE_WORKER_MAIL_TYPES)
  const latest = unread.at(-1)
  if (!latest) {
    return false
  }
  const count = unread.length
  const plural = count === 1 ? '' : 's'
  const id = `msg_undelivered_${createHash('sha256')
    .update(JSON.stringify([dispatchId, options.kind, latest.id]))
    .digest('hex')
    .slice(0, 24)}`
  const describe = (task: string) => {
    const summary = `${count} queued message${plural} (latest: "${latest.subject}")`
    if (options.kind === 'stopped') {
      return {
        subject: 'Mail did not reach the stopped worker',
        body: `The worker of ${task} stopped before reading ${summary}. The mail is kept for your next send to dispatch:${dispatchId}.`
      }
    }
    if (options.kind === 'ended') {
      return {
        subject: 'Mail did not reach the ended worker',
        body: `The worker of ${task} ended (${reason}) before reading ${summary}. Review or resend to a replacement worker.`
      }
    }
    return {
      subject: 'Queued mail has not reached the worker',
      body: `${summary} for the worker of ${task} ${count === 1 ? 'is' : 'are'} still unread: ${reason} Check or stop the worker (\`orchestration worker-stop --dispatch ${dispatchId}\`), or wait if recovery is expected.`
    }
  }
  return (
    escalateWorkerFailure(
      db,
      dispatch,
      {
        id,
        from: `dispatch:${dispatchId}`,
        mailbox: () => dispatchReportMailbox(db, dispatch),
        describe,
        payload: {
          dispatchId,
          kind: options.kind,
          reason,
          unreadCount: count,
          latestMessageId: latest.id
        }
      },
      notify
    ) !== null
  )
}

/** Bounces unread mail once when a worker stops, using the runtime's notification callback. */
export function bounceStoppedWorkerUnreadMail(
  runtime: { notifyMessageArrived: (handle: string, messageType: string) => void },
  db: OrchestrationDb,
  dispatchId: string
): boolean {
  return bounceUnreadWorkerMail(
    db,
    dispatchId,
    'worker was stopped',
    (handle, type) => runtime.notifyMessageArrived(handle, type),
    { kind: 'stopped' }
  )
}

type HeldCheckResult = { description: string; scheduledUsageLimit?: boolean } | null

type StrandedMailCheck = {
  getDb: () => OrchestrationDb | null
  dispatchId: string
  messageId: string
  readHold: () => Promise<HeldCheckResult>
  notify: (handle: string, messageType: string) => void
}

function isOpenWithUnread(db: OrchestrationDb | null, dispatchId: string): boolean {
  const status = db?.getDispatchContextById(dispatchId)?.status
  return Boolean(
    db &&
    (status === 'pending' || status === 'dispatched') &&
    db.getUnreadMessages(`dispatch:${dispatchId}`, BOUNCEABLE_WORKER_MAIL_TYPES).length > 0
  )
}

/** Per-runtime bounded monitor: one unref'd timer per held active Dispatch to bounce stranded queued mail once. */
export class StrandedWorkerMailMonitor {
  private readonly timers = new Map<
    string,
    { messageId: string; timer: ReturnType<typeof setTimeout> }
  >()

  constructor(private readonly delayMs = STRANDED_WORKER_MAIL_BOUNCE_MS) {}

  arm(check: StrandedMailCheck): void {
    const existing = this.timers.get(check.dispatchId)
    if (existing?.messageId === check.messageId) {
      return
    }
    if (existing) {
      clearTimeout(existing.timer)
    }
    const entry = {
      messageId: check.messageId,
      timer: setTimeout(() => {
        if (this.timers.get(check.dispatchId) === entry) {
          this.timers.delete(check.dispatchId)
        }
        void this.fire(check).catch((error: unknown) => {
          console.warn('[orchestration] stranded worker mail check failed', check.dispatchId, error)
        })
      }, this.delayMs)
    }
    entry.timer.unref?.()
    this.timers.set(check.dispatchId, entry)
  }

  retire(getDb: () => OrchestrationDb | null, dispatchId: string | null): void {
    if (this.timers.size === 0) {
      return
    }
    const db = getDb()
    for (const id of dispatchId === null ? [...this.timers.keys()] : [dispatchId]) {
      const entry = this.timers.get(id)
      const status = entry ? db?.getDispatchContextById(id)?.status : undefined
      if (entry && status !== 'pending' && status !== 'dispatched') {
        clearTimeout(entry.timer)
        this.timers.delete(id)
      }
    }
  }

  dispose(): void {
    for (const entry of this.timers.values()) {
      clearTimeout(entry.timer)
    }
    this.timers.clear()
  }

  private async fire(check: StrandedMailCheck): Promise<void> {
    if (!isOpenWithUnread(check.getDb(), check.dispatchId)) {
      return
    }
    const hold = await check.readHold()
    const dbAfter = hold && !hold.scheduledUsageLimit ? check.getDb() : null
    if (hold && dbAfter && isOpenWithUnread(dbAfter, check.dispatchId)) {
      bounceUnreadWorkerMail(dbAfter, check.dispatchId, hold.description, check.notify, {
        kind: 'held'
      })
    }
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

/** Arms the per-runtime stranded-mail timer when a Dispatch send lands under a non-scheduled delivery hold. */
export function armStrandedDispatchMailIfHeld(
  runtime: {
    notifyMessageArrived?: (handle: string, messageType: string) => void
    getOrchestrationDb?: () => OrchestrationDb
  },
  db: OrchestrationDb,
  recipient: string,
  sent: object,
  scheduledUsageLimit: boolean,
  readCurrentHold: (currentDb: OrchestrationDb) => Promise<HeldCheckResult>
): void {
  const message = 'message' in sent && typeof sent.message === 'object' ? sent.message : null
  const messageId =
    message !== null && 'id' in message && typeof message.id === 'string' ? message.id : null
  if (
    !recipient.startsWith('dispatch:') ||
    scheduledUsageLimit ||
    !runtime.notifyMessageArrived ||
    !messageId
  ) {
    return
  }
  const monitor = monitorsByRuntime.get(runtime) ?? new StrandedWorkerMailMonitor()
  monitorsByRuntime.set(runtime, monitor)
  const getDb = () => (runtime.getOrchestrationDb ? runtime.getOrchestrationDb() : db)
  monitor.arm({
    getDb,
    dispatchId: recipient.slice('dispatch:'.length),
    messageId,
    readHold: () => readCurrentHold(getDb()).catch(() => null),
    notify: (handle, type) => runtime.notifyMessageArrived?.(handle, type)
  })
}
