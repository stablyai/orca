// The person's own yes to one message, asked by Orca and not by Codex: Codex's full access never asks
// and its auto review answers for the person, so neither counts here.
export const APPROVAL_TTL_MS = 120_000
const UNANSWERED_LIMIT = 3
export const COOLDOWN_MS = 5 * 60_000

export type SendOnceQuestion = { message: string; detail: string }

/** Shows Send once / Cancel, and closes the question when the signal aborts. */
export type AskSendOnce = (
  question: SendOnceQuestion,
  signal: AbortSignal
) => Promise<'allowed' | 'cancelled' | 'unavailable'>

export type ApprovalOutcome =
  | 'sent_once'
  | 'cancelled'
  | 'timeout'
  | 'disconnected'
  | 'unavailable'
  | 'pending_other'
  | 'cooling_down'

export type ApprovalResult = {
  outcome: ApprovalOutcome
  durationMs: number
  /** True once, and only for the digest the person was shown. */
  consume: (digest: string) => boolean
}

export class OrchestrationBridgeApprovals {
  private readonly asking = new Set<string>()
  /** Questions in a row one chat got no yes to, and when the last ended. */
  private readonly unapproved = new Map<string, { count: number; at: number }>()

  constructor(private readonly ask: AskSendOnce) {}

  async request(
    of: { sessionId: string; digest: string; question: SendOnceQuestion },
    signal: AbortSignal
  ): Promise<ApprovalResult> {
    // One question per chat, so an agent can't stack dialogs until one is clicked through.
    if (this.asking.has(of.sessionId)) {
      return { outcome: 'pending_other', durationMs: 0, consume: () => false }
    }
    const past = this.unapproved.get(of.sessionId)
    if (past && past.count >= UNANSWERED_LIMIT && Date.now() - past.at < COOLDOWN_MS) {
      return { outcome: 'cooling_down', durationMs: 0, consume: () => false }
    }
    this.asking.add(of.sessionId)
    const startedAt = Date.now()
    const expired = new AbortController()
    const timer = setTimeout(() => expired.abort(), APPROVAL_TTL_MS)
    const closed = AbortSignal.any([signal, expired.signal])
    const ended = (): ApprovalOutcome | null =>
      signal.aborted ? 'disconnected' : expired.signal.aborted ? 'timeout' : null
    try {
      const answer = closed.aborted
        ? 'unavailable'
        : await Promise.race([
            this.ask(of.question, closed).catch(() => 'unavailable' as const),
            new Promise<'unavailable'>((done) =>
              closed.addEventListener('abort', () => done('unavailable'), { once: true })
            )
          ])
      // A click that lands after the question ended is not an answer to it.
      const outcome = ended() ?? (answer === 'allowed' ? 'sent_once' : answer)
      this.note(of.sessionId, outcome)
      let unused = outcome === 'sent_once'
      return {
        outcome,
        durationMs: Date.now() - startedAt,
        consume: (digest) => {
          const valid = unused && digest === of.digest && Date.now() - startedAt < APPROVAL_TTL_MS
          unused = false
          return valid
        }
      }
    } finally {
      clearTimeout(timer)
      this.asking.delete(of.sessionId)
    }
  }

  private note(sessionId: string, outcome: ApprovalOutcome): void {
    const now = Date.now()
    for (const [id, past] of this.unapproved) {
      if (now - past.at >= COOLDOWN_MS) {
        this.unapproved.delete(id)
      }
    }
    if (outcome === 'sent_once') {
      this.unapproved.delete(sessionId)
    } else if (outcome === 'cancelled' || outcome === 'timeout') {
      const count = (this.unapproved.get(sessionId)?.count ?? 0) + 1
      this.unapproved.set(sessionId, { count, at: now })
    }
  }
}
