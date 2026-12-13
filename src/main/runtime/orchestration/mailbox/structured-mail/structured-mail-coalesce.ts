import type { MailboxWakeScheduler } from '../mailbox-wake-scheduler'
import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'

/** How long FYI-only mail waits before it starts an idle chat, so a burst lands in one turn. */
export const STRUCTURED_MAIL_COALESCE_MS = 2_000

type CoalesceFields = Pick<
  MessageRow,
  'type' | 'priority' | 'thread_id' | 'reply_to' | 'from_handle'
>

export function isFyi(message: CoalesceFields): boolean {
  return (
    message.type === 'status' &&
    message.priority === 'normal' &&
    !message.thread_id &&
    !message.reply_to &&
    !message.from_handle.startsWith('orca:')
  )
}

/** Whether this mail may wait a moment before it starts an idle chat: only agent FYIs to a
 *  coordinator or bot. Anything that needs action (questions, reports, blockers, answers, Orca's own
 *  notices, a coordinator's steering of its worker) starts the chat at once. */
export function coalescesBeforeIdleStart(
  mailboxHandle: string,
  batch: readonly CoalesceFields[]
): boolean {
  return !mailboxHandle.startsWith('dispatch:') && batch.every(isFyi)
}

/** Unread mail of this mailbox after `after` (a sequence): whether any of it needs action, and the
 *  newest sequence seen. The inbox index seeks to `after`, so a wait reads each arrival once. */
function scanUnread(
  db: OrchestrationDb,
  mailboxHandle: string,
  after: number
): { action: boolean; through: number } {
  const row = db.db
    .prepare(
      `SELECT MAX(sequence) AS through,
              MAX(NOT (type = 'status' AND priority = 'normal' AND thread_id IS NULL
                AND reply_to IS NULL AND from_handle NOT LIKE 'orca:%')) AS action
         FROM messages
        WHERE to_handle = ? AND read = 0 AND sequence > ? AND delivered_at IS NULL`
    )
    .get(mailboxHandle, after)
  return {
    action: Number(row?.action ?? 0) === 1,
    through: Math.max(after, Number(row?.through ?? after))
  }
}

/** Per mailbox: FYI-only mail waiting for the rest of its burst, and the timer that ends the wait. */
export class StructuredMailBurstWait {
  /** `fired`: the window is over, so the next pass sends whatever is waiting. `through`: the newest
   *  unread sequence already known to need no action. */
  private readonly waiting = new Map<
    string,
    { fired: boolean; through: number; timer: ReturnType<typeof setTimeout> }
  >()

  constructor(
    private readonly deps: {
      wakeScheduler: () => MailboxWakeScheduler | undefined
      /** A send would start a turn now; false when unreadable. */
      idle: (sessionId: string) => Promise<boolean>
      redrive: (mailboxHandle: string) => void
    }
  ) {}

  /** A wait still holds: checked before a pass reads the mailbox's mail, so an arrival inside the
   *  window costs a read of that arrival alone. Mail that needs action, or the chat working, ends it. */
  async holding(db: OrchestrationDb, mailboxHandle: string, sessionId: string): Promise<boolean> {
    const waiting = this.waiting.get(mailboxHandle)
    if (!waiting || waiting.fired) {
      return false
    }
    if (this.deps.wakeScheduler()?.policyFor(mailboxHandle)) {
      this.end(mailboxHandle)
      return false
    }
    const scan = scanUnread(db, mailboxHandle, waiting.through)
    if (scan.action) {
      return false
    }
    waiting.through = scan.through
    return (
      (await this.deps.idle(sessionId).catch(() => false)) === true &&
      this.waiting.get(mailboxHandle) === waiting
    )
  }

  /** FYI-only mail to an idle chat waits a moment for the rest of its burst. Mail that needs action
   *  never waits, and takes the waiting mail with it. A wait `holding` let go ends here. */
  async waits(
    db: OrchestrationDb,
    mailboxHandle: string,
    sessionId: string,
    batch: readonly MessageRow[]
  ): Promise<boolean> {
    const scheduler = this.deps.wakeScheduler()
    const policy = scheduler?.policyFor(mailboxHandle)
    if (scheduler && policy) {
      // Configured mail replaces the short FYI window, but only when a send starts a turn.
      this.end(mailboxHandle)
      const idle = await this.deps.idle(sessionId).catch(() => false)
      return scheduler.holds(mailboxHandle, idle ? policy : undefined, batch)
    }
    if (this.waiting.has(mailboxHandle) || !coalescesBeforeIdleStart(mailboxHandle, batch)) {
      this.end(mailboxHandle)
      return false
    }
    // The chat first: a working chat never waits, so it never pays for the scan.
    if ((await this.deps.idle(sessionId).catch(() => false)) !== true) {
      return false
    }
    const scan = scanUnread(db, mailboxHandle, 0)
    if (scan.action) {
      return false
    }
    const entry = {
      fired: false,
      through: scan.through,
      timer: setTimeout(() => {
        entry.fired = true
        this.deps.redrive(mailboxHandle)
      }, STRUCTURED_MAIL_COALESCE_MS)
    }
    entry.timer.unref?.()
    this.waiting.set(mailboxHandle, entry)
    return true
  }

  end(mailboxHandle: string): void {
    const waiting = this.waiting.get(mailboxHandle)
    if (waiting) {
      clearTimeout(waiting.timer)
      this.waiting.delete(mailboxHandle)
    }
  }
}
