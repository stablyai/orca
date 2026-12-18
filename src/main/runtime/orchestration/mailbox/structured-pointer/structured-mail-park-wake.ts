import type { MessageRow } from '../../db/orchestration-records'
import type { StructuredMailResend } from '../structured-mail/structured-mail-custody'

export function isStructuredMailResend(
  input: readonly MessageRow[] | readonly StructuredMailResend[]
): input is readonly StructuredMailResend[] {
  return input.length > 0 && 'row' in input[0]!
}

/** Attach/wake a still-reachable chat, schedule start retries, then run a fresh mailbox pass. */
export function wakeParkedStructuredMail(input: {
  wakeQueue: (sessionId: string, mailboxHandle?: string) => void | Promise<void>
  redeliver: (mailboxHandle: string) => void
  scheduleRefused?: () => void
  sessionId: string
  mailboxHandle: string
}): void {
  const { wakeQueue, redeliver, scheduleRefused, sessionId, mailboxHandle } = input
  void Promise.resolve(wakeQueue(sessionId, mailboxHandle)).then(
    () => {
      queueMicrotask(() => redeliver(mailboxHandle))
    },
    (error: unknown) => {
      console.warn('[orchestration] waking parked structured mail failed', {
        sessionId,
        mailboxHandle,
        error
      })
    }
  )
  scheduleRefused?.()
}
