import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'

/** How long FYI-only mail waits before it starts an idle chat, so a burst lands in one turn. */
export const STRUCTURED_MAIL_COALESCE_MS = 2_000

type CoalesceFields = Pick<
  MessageRow,
  'type' | 'priority' | 'thread_id' | 'reply_to' | 'from_handle'
>

function isFyi(message: CoalesceFields): boolean {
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

/** Unread mail of this mailbox, past the selected page or held back by its owner, that needs action. */
function actionPending(db: OrchestrationDb, mailboxHandle: string): boolean {
  return (
    db.db
      .prepare(
        `SELECT 1 AS pending FROM messages
          WHERE to_handle = ? AND read = 0 AND delivered_at IS NULL
            AND NOT (type = 'status' AND priority = 'normal' AND thread_id IS NULL
              AND reply_to IS NULL AND from_handle NOT LIKE 'orca:%')
          LIMIT 1`
      )
      .get(mailboxHandle) !== undefined
  )
}

/** Per mailbox: FYI-only mail waiting for the rest of its burst, and the timer that ends the wait. */
export class StructuredMailBurstWait {
  /** `fired`: the window is over, so the next pass sends whatever is waiting. */
  private readonly waiting = new Map<
    string,
    { fired: boolean; timer: ReturnType<typeof setTimeout> }
  >()

  constructor(
    private readonly deps: {
      /** No turn is running; false when unreadable. */
      idle: (sessionId: string) => Promise<boolean>
      redrive: (mailboxHandle: string) => void
    }
  ) {}

  /** A wait still holds: checked before a pass reads the mailbox's mail, so arrivals inside the
   *  window don't each reread it. Mail that needs action, or the chat working, ends the hold. */
  async holding(db: OrchestrationDb, mailboxHandle: string, sessionId: string): Promise<boolean> {
    const waiting = this.waiting.get(mailboxHandle)
    return (
      waiting !== undefined &&
      !waiting.fired &&
      !actionPending(db, mailboxHandle) &&
      (await this.deps.idle(sessionId).catch(() => false)) === true &&
      this.waiting.get(mailboxHandle) === waiting
    )
  }

  /** FYI-only mail to an idle chat waits a moment for the rest of its burst. Mail that needs action
   *  never waits, and takes the waiting mail with it. */
  async waits(
    db: OrchestrationDb,
    mailboxHandle: string,
    sessionId: string,
    batch: readonly CoalesceFields[]
  ): Promise<boolean> {
    if (!coalescesBeforeIdleStart(mailboxHandle, batch) || actionPending(db, mailboxHandle)) {
      this.end(mailboxHandle)
      return false
    }
    // Unreadable or working: send now; a running turn takes mail in at its next step anyway.
    const idle = (await this.deps.idle(sessionId).catch(() => false)) === true
    const waiting = this.waiting.get(mailboxHandle)
    if (waiting) {
      if (!waiting.fired && idle) {
        return true
      }
      this.end(mailboxHandle)
      return false
    }
    if (!idle) {
      return false
    }
    const entry = {
      fired: false,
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
