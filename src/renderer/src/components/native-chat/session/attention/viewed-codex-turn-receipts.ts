import type { StructuredSubjectRead } from '@/attention/agent-subject-read-actions'
import type { ProviderReadOutcome } from '../../../../../../shared/agent-session/view/agent-session-attention'

type Attempt = {
  key: string
  sequence: number
  retryAfter?: number
  first: boolean
}

/** One chat's provider receipts. Only a subsequent on-screen read can retry a failed write. */
export class ViewedCodexTurnReceipts {
  private latest?: Attempt
  private readonly inFlight = new Map<string, Attempt>()

  canRetry = (read: StructuredSubjectRead): boolean => {
    const attempt = this.latest
    return (
      attempt !== undefined &&
      attempt.key === receiptKey(read) &&
      attempt.retryAfter !== undefined &&
      ((attempt.first && read.observedCursor.sequence > attempt.sequence) ||
        Date.now() >= attempt.retryAfter)
    )
  }

  begin(read: StructuredSubjectRead): ((outcome?: ProviderReadOutcome) => void) | undefined {
    const key = receiptKey(read)
    if (!key) {
      return undefined
    }
    const pending = this.inFlight.get(key)
    if (pending) {
      this.latest = pending
      return undefined
    }
    const first = this.latest?.key !== key
    if (!first && !this.canRetry(read)) {
      return undefined
    }
    const attempt: Attempt = { key, first, sequence: read.observedCursor.sequence }
    this.latest = attempt
    this.inFlight.set(key, attempt)
    return (outcome) => {
      this.inFlight.delete(key)
      if (outcome === 'retry') {
        // Let the first cursor advance retry immediately, then rate-limit repeated refusals.
        attempt.retryAfter = Date.now() + 3000
      }
    }
  }
}

function receiptKey(read: StructuredSubjectRead): string | undefined {
  return (
    read.observedCodexTurnId &&
    JSON.stringify([read.observedCursor.epoch, read.observedCodexTurnId])
  )
}
