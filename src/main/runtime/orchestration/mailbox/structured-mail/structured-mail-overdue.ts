import { scheduleMailRecheck, type MailDatabaseOwner } from './structured-mail-recheck'
import type { StructuredMailSendRow } from '../../db/messages/structured-mail-send-store'
import { ORCHESTRATION_READINESS_TIMEOUT_MS } from '../../../../../shared/orchestration/orchestration-timing-budgets'

/** A send the chat still holds as waiting while it sits idle: once that outlasts the budget a send
 *  has for the agent to take it, nothing will hand it over (a restart can leave a handover pending
 *  for good), so the lane treats it as in doubt. Timed from when this runtime first saw it so, never
 *  from before a restart. */
export class StructuredMailOverdue {
  /** Per mailbox: each send's key and when this runtime first saw it overdue-able. */
  private readonly since = new Map<string, Map<string, number>>()
  private readonly timers = new Map<string, () => void>()

  constructor(
    private readonly recheck: (mailboxHandle: string) => void,
    private readonly getDb?: MailDatabaseOwner
  ) {}

  /** Whether this waiting send is overdue now; a send not yet overdue is checked again when it would be.
   *  Timed per attempt and per journal epoch: a newer attempt, or the same one read in a newer epoch,
   *  starts its own clock, so an earlier observation can never make it overdue. */
  overdue(row: StructuredMailSendRow, epoch: string, idle: boolean, now = Date.now()): boolean {
    const sends = this.since.get(row.mailbox_handle) ?? new Map<string, number>()
    const key = `${sendKey(row)}\0${epoch}`
    if (!idle) {
      // A working or held chat hands it over at its own pace.
      sends.delete(key)
      return false
    }
    const since = sends.get(key) ?? now
    sends.set(key, since)
    this.since.set(row.mailbox_handle, sends)
    const left = since + ORCHESTRATION_READINESS_TIMEOUT_MS - now
    if (left <= 0) {
      sends.delete(key)
      return true
    }
    this.schedule(row.mailbox_handle, left)
    return false
  }

  /** After a settle: forget the mailbox's sends that are no longer waiting. */
  keepOnly(mailboxHandle: string, waiting: readonly StructuredMailSendRow[]): void {
    const sends = this.since.get(mailboxHandle)
    if (sends) {
      const kept = new Set(waiting.map(sendKey))
      for (const key of sends.keys()) {
        if (!kept.has(key.slice(0, key.lastIndexOf('\0')))) {
          sends.delete(key)
        }
      }
    }
    if (!sends?.size) {
      this.forget(mailboxHandle)
    }
  }

  /** Settlement hooks bound to one mailbox, reading each chat's idle status at most once per pass. */
  forMailbox(
    mailboxHandle: string,
    host: {
      mailHeld?: (sessionId: string, mailboxHandle?: string) => boolean
      idle?: (sessionId: string) => Promise<boolean>
    }
  ) {
    const idle = new Map<string, Promise<boolean>>()
    const idleOnce = (sessionId: string): Promise<boolean> => {
      let read = idle.get(sessionId)
      if (!read) {
        read = Promise.resolve(
          !host.mailHeld?.(sessionId, mailboxHandle) &&
            (host.idle?.(sessionId).catch(() => false) ?? false)
        )
        idle.set(sessionId, read)
      }
      return read
    }
    return {
      check: async (row: StructuredMailSendRow, epoch: string) =>
        this.overdue(row, epoch, await idleOnce(row.session_id)),
      waiting: (rows: readonly StructuredMailSendRow[]) => this.keepOnly(mailboxHandle, rows)
    }
  }

  /** Nothing of the mailbox is left in any chat. */
  forget(mailboxHandle: string): void {
    this.since.delete(mailboxHandle)
    this.timers.get(mailboxHandle)?.()
    this.timers.delete(mailboxHandle)
  }

  private schedule(mailboxHandle: string, ms: number): void {
    if (this.timers.has(mailboxHandle)) {
      return
    }
    const cancel = scheduleMailRecheck(
      ms,
      () => {
        this.timers.delete(mailboxHandle)
        this.recheck(mailboxHandle)
      },
      () => this.forget(mailboxHandle),
      this.getDb
    )
    if (cancel) {
      this.timers.set(mailboxHandle, cancel)
    } else {
      this.forget(mailboxHandle)
    }
  }
}

function sendKey(row: StructuredMailSendRow): string {
  return `${row.message_id}\0${row.operation_id}`
}
