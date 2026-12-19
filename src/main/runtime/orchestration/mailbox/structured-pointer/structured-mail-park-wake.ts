import type { MessageRow } from '../../db/orchestration-records'
import type { StructuredMailResend } from '../structured-mail/structured-mail-custody'

export function isStructuredMailResend(
  input: readonly MessageRow[] | readonly StructuredMailResend[]
): input is readonly StructuredMailResend[] {
  return input.length > 0 && 'row' in input[0]!
}

/** Attach/wake a still-reachable chat and schedule start retries. Redeliver immediately only when
 *  the wake makes a missing fence usable. A park that already had a fence waits on refused backoff. */
export function wakeParkedStructuredMail(input: {
  wakeQueue: (sessionId: string, mailboxHandle?: string) => void | Promise<void>
  redeliver: (mailboxHandle: string) => void
  scheduleRefused?: () => void
  currentFence?: () => number | null
  sessionId: string
  mailboxHandle: string
}): void {
  const { wakeQueue, redeliver, scheduleRefused, currentFence, sessionId, mailboxHandle } = input
  const fenceBefore = currentFence?.() ?? null
  void Promise.resolve(wakeQueue(sessionId, mailboxHandle)).then(
    () => {
      if (fenceBefore === null && (currentFence?.() ?? null) !== null) {
        queueMicrotask(() => redeliver(mailboxHandle))
      }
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

/** Park wake for card admission: skip when the chat cannot retry a start, else wake and redeliver. */
export function wakeParkedStructuredMailRetry(
  allowed: boolean,
  input: Parameters<typeof wakeParkedStructuredMail>[0]
): void {
  if (allowed) {
    wakeParkedStructuredMail(input)
  }
}
