import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type * as reads from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import * as refresh from '../pull-requests/refresh/pr-refresh-coordinator'
import { readPRReviews } from './pr-review-read'
import type { PRWatchStorage } from './pr-watch-storage'
import { parsePRKey, prKeyOf } from './pr-watch-types'

/**
 * New reviews on a watched PR become lines in the chats that acted on it before them. It rides on
 * the reads the CI-line watch already schedules: a PR is read for reviews only when one of those
 * reads shows it changed (`updatedAt`, or the review decision), so a quiet PR costs nothing more.
 */
export class PRReviewWatch {
  /** Per PR, what its last reviews read saw of it. */
  private readonly seen = new Map<string, string>()
  /** Per PR, the checkout its in-flight read goes through. */
  private readonly reading = new Map<string, reads.GitHubPRRefreshCandidate>()
  /** Per PR, the newest outcome that came during its read: a review it shows is read after,
   *  even if the watch ended meanwhile and no later outcome comes. */
  private readonly queued = new Map<
    string,
    { outcome: reads.PRRefreshOutcome; candidate: reads.GitHubPRRefreshCandidate }
  >()
  private stopObserving: (() => void) | null = null

  constructor(
    private readonly deps: {
      database: PRWatchStorage
      /** The checkout a watched PR is read through; null once nothing watches it. */
      watched: (prKey: string) => reads.GitHubPRRefreshCandidate | null
      owe: (chatId: string) => void
      /** Logins the user marked as review bots, on top of the built-in bot detection. */
      botAuthorOverrides: () => ReadonlySet<string>
      logger: Pick<StructuredAgentSessionLogger, 'warn'>
      now?: () => number
    }
  ) {}

  start(): void {
    this.stopObserving ??= refresh.addPRRefreshOutcomeObserver((_candidate, outcome) => {
      void this.observe(outcome)
    })
  }

  stop(): void {
    this.stopObserving?.()
    this.stopObserving = null
    this.seen.clear()
    this.queued.clear()
  }

  private async observe(
    outcome: reads.PRRefreshOutcome,
    captured?: reads.GitHubPRRefreshCandidate
  ): Promise<void> {
    const pr = outcome.kind === 'found' ? outcome.pr : null
    const prKey = pr ? prKeyOf(pr) : null
    const repository = prKey ? parsePRKey(prKey) : null
    if (!pr || !prKey || !repository) {
      return
    }
    const inFlight = this.reading.get(prKey)
    if (inFlight) {
      this.queued.set(prKey, { outcome, candidate: inFlight })
      return
    }
    const candidate = captured ?? this.deps.watched(prKey)
    const seen = `${pr.updatedAt}\0${pr.reviewDecision ?? ''}`
    if (!candidate) {
      this.seen.delete(prKey)
      return
    }
    if (this.seen.get(prKey) === seen) {
      return
    }
    this.reading.set(prKey, candidate)
    try {
      const reviews = await readPRReviews(candidate, repository, this.deps.botAuthorOverrides())
      if (!this.stopObserving || this.deps.database.isClosed) {
        return
      }
      const chatIds = await this.deps.database.write({
        kind: 'reviews',
        read: { prKey, reviews, observedAt: (this.deps.now ?? Date.now)() }
      })
      this.seen.set(prKey, seen)
      chatIds.forEach((chatId) => this.deps.owe(chatId))
    } catch (error) {
      this.deps.logger.warn('reading a PR’s reviews failed', { scope: 'pr-watch', prKey, error })
    } finally {
      this.reading.delete(prKey)
      const next = this.queued.get(prKey)
      this.queued.delete(prKey)
      if (next && this.stopObserving) {
        void this.observe(next.outcome, next.candidate)
      }
    }
  }
}
