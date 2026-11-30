import type { MessageRow } from '../../db/orchestration-records'

/** How long FYI-only mail waits before it starts an idle chat, so a burst lands in one turn. */
export const STRUCTURED_MAIL_COALESCE_MS = 2_000

/** Whether this mail may wait a moment before it starts an idle chat: only agent FYIs to a
 *  coordinator or bot. Anything that needs action (questions, reports, blockers, answers, Orca's own
 *  notices, a coordinator's steering of its worker) starts the chat at once. */
export function coalescesBeforeIdleStart(
  mailboxHandle: string,
  batch: readonly Pick<MessageRow, 'type' | 'priority' | 'thread_id' | 'reply_to' | 'from_handle'>[]
): boolean {
  return (
    !mailboxHandle.startsWith('dispatch:') &&
    batch.every(
      (message) =>
        message.type === 'status' &&
        message.priority === 'normal' &&
        !message.thread_id &&
        !message.reply_to &&
        !message.from_handle.startsWith('orca:')
    )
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

  /** FYI-only mail to an idle chat waits a moment for the rest of its burst. Mail that needs action
   *  never waits, and takes the waiting mail with it. */
  async waits(
    mailboxHandle: string,
    sessionId: string,
    batch: Parameters<typeof coalescesBeforeIdleStart>[1]
  ): Promise<boolean> {
    if (!coalescesBeforeIdleStart(mailboxHandle, batch)) {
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
