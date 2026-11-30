import type { StructuredMailSendRow } from '../../db/messages/structured-mail-send-store'
import { ORCHESTRATION_READINESS_TIMEOUT_MS } from '../../../../../shared/orchestration/orchestration-timing-budgets'

/** A send the chat still holds as waiting while it sits idle: once that outlasts the budget a send
 *  has for the agent to take it, nothing will hand it over (a restart can leave a handover pending
 *  for good), so the lane treats it as in doubt. Timed from when this runtime first saw it so, never
 *  from before a restart. */
export class StructuredMailOverdue {
  private readonly since = new Map<string, number>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(private readonly recheck: (mailboxHandle: string) => void) {}

  /** Whether this waiting send is overdue now; a send not yet overdue is checked again when it would be. */
  overdue(row: StructuredMailSendRow, idle: boolean, now = Date.now()): boolean {
    const key = sendKey(row)
    if (!idle) {
      // A working or held chat hands it over at its own pace.
      this.since.delete(key)
      return false
    }
    const since = this.since.get(key) ?? now
    this.since.set(key, since)
    const left = since + ORCHESTRATION_READINESS_TIMEOUT_MS - now
    if (left <= 0) {
      this.since.delete(key)
      return true
    }
    this.schedule(row.mailbox_handle, left)
    return false
  }

  /** After a settle: forget the mailbox's sends that are no longer waiting. */
  keepOnly(mailboxHandle: string, waiting: readonly StructuredMailSendRow[]): void {
    const kept = new Set(waiting.map(sendKey))
    for (const key of this.since.keys()) {
      if (key.startsWith(`${mailboxHandle}\0`) && !kept.has(key)) {
        this.since.delete(key)
      }
    }
    if (![...this.since.keys()].some((key) => key.startsWith(`${mailboxHandle}\0`))) {
      clearTimeout(this.timers.get(mailboxHandle))
      this.timers.delete(mailboxHandle)
    }
  }

  private schedule(mailboxHandle: string, ms: number): void {
    if (this.timers.has(mailboxHandle)) {
      return
    }
    const timer = setTimeout(() => {
      this.timers.delete(mailboxHandle)
      this.recheck(mailboxHandle)
    }, ms)
    timer.unref?.()
    this.timers.set(mailboxHandle, timer)
  }
}

function sendKey(row: StructuredMailSendRow): string {
  return `${row.mailbox_handle}\0${row.message_id}\0${row.operation_id}`
}
