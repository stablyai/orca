import type { AppStoreGet, AppStoreSet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import { capRecordByInsertionOrder } from '../cache/cache-policy'
import { clearLinkedReview } from '../pull-requests/linked-review-clear'
import {
  deletePRRefreshStartedEntry,
  pruneExpiredPRRefreshStartedEntries
} from '../pull-requests/pr-result-cache'
import { prRefreshStartedLinkedReviewScopes } from '../requests/request-coordination'
import { capPrRefreshStates, pruneExpiredPRRefreshStates } from './pr-refresh-state'
import type { LinkedPRClear, PRRefreshEventDraft } from './refresh-event-draft'
import { applyRefreshOutcome } from './refresh-event-outcome'
import { applyRefreshStatus } from './refresh-event-status'

export const createRefreshEventActions = (
  set: AppStoreSet,
  get: AppStoreGet
): Pick<GitHubSlice, 'applyGitHubPRRefreshEvent'> => ({
  applyGitHubPRRefreshEvent: (event) => {
    pruneExpiredPRRefreshStartedEntries()
    const linkedPRClears: LinkedPRClear[] = []
    set((s) => {
      const nextSequences = { ...s.prRefreshSequences }
      const prunedStates = pruneExpiredPRRefreshStates(s.prRefreshStates)
      const draft: PRRefreshEventDraft = {
        state: s,
        prRefreshStates: { ...prunedStates },
        prCache: s.prCache,
        hostedReviewCache: s.hostedReviewCache ?? {},
        linkedPRClears
      }
      let changed = prunedStates !== s.prRefreshStates

      for (const alias of event.aliases) {
        const previousSequence = Math.max(
          nextSequences[alias.cacheKey] ?? 0,
          prRefreshStartedLinkedReviewScopes.get(alias.cacheKey)?.sequence ?? 0
        )
        // Why: a request main ends without data closes at its own sequence, while it is still the
        // one shown loading; an older request or a repeat never overwrites a newer state.
        const completesOwnedRequest =
          event.status === 'skipped' &&
          event.sequence === previousSequence &&
          draft.prRefreshStates[alias.cacheKey]?.status === 'in-flight'
        if (
          event.outcome
            ? event.sequence < previousSequence
            : event.sequence <= previousSequence && !completesOwnedRequest
        ) {
          if (event.outcome || event.status !== 'in-flight') {
            deletePRRefreshStartedEntry(event.sequence, alias.cacheKey)
          }
          continue
        }
        // Why: delete-then-set re-orders this key last so capRecordByInsertionOrder evicts idle, not active, keys.
        delete nextSequences[alias.cacheKey]
        nextSequences[alias.cacheKey] = event.sequence
        changed = true

        if (event.outcome) {
          applyRefreshOutcome(draft, event, alias, previousSequence)
        } else if (event.status) {
          applyRefreshStatus(draft, event, alias, previousSequence)
        }
      }

      // Preserve root identity so no-op writes do not notify every store subscriber.
      return changed
        ? {
            prRefreshSequences: capRecordByInsertionOrder(nextSequences),
            // Why: bound prRefreshStates with status-aware eviction so visible in-progress pills survive.
            prRefreshStates: capPrRefreshStates(draft.prRefreshStates),
            prCache: draft.prCache,
            hostedReviewCache: draft.hostedReviewCache
          }
        : s
    })
    // Why after the write: the same guarded clear as a direct refresh, against the new state.
    for (const clear of linkedPRClears) {
      clearLinkedReview(get, clear.scope, clear, clear.kind)
    }
  }
})
