import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import {
  PR_WATCH_INACTIVITY_CUTOFF_MS,
  PR_WATCH_MAX_CI_CONFLICT_CYCLES,
  PR_WATCH_MAX_COMMENT_ONLY_WAKES,
  createInitialPrWatch,
  watchedPrSubject,
  type AutomationPrWatch,
  type PrWatchPauseReason
} from '../../shared/automations/automation-pr-watch'
import type { PRComment } from '../../shared/github/comments/comment-types'
import { createBotAuthorOverrideSet } from '../../shared/source-control/review-comments/pr-bot-author-overrides'
import { isBotPRComment } from '../../shared/source-control/review-comments/pr-comment-audience'

export type BotPrWatchCandidate = Pick<
  Automation,
  'id' | 'enabled' | 'bot' | 'on' | 'once' | 'dtstart' | 'createdAt' | 'updatedAt' | 'prWatch'
>

export type BotPrWatchSettings = {
  readonly prBotAuthorOverrides?: readonly string[]
}

export type BotPrWatchDecision =
  | { kind: 'wake'; nextWatch: AutomationPrWatch; deleteAfterRun?: true }
  | { kind: 'drop'; reason: string; nextWatch?: AutomationPrWatch; deleteWatch?: true }
  | {
      kind: 'pause'
      reason: PrWatchPauseReason
      nextWatch: AutomationPrWatch
      handOffMessage: string
    }

const CI_FAILURE_RE = /\b(fail(?:ed|ure|ing)?|cancel(?:led|ed)|timed?\s*out|error)\b/i

function pause(
  watch: AutomationPrWatch,
  reason: PrWatchPauseReason,
  extra?: Partial<AutomationPrWatch>
): BotPrWatchDecision {
  const detail =
    reason === 'ci_conflict_cap'
      ? `after ${PR_WATCH_MAX_CI_CONFLICT_CYCLES} automatic CI/conflict fix cycles without human input`
      : reason === 'comment_cap'
        ? `after ${PR_WATCH_MAX_COMMENT_ONLY_WAKES} consecutive comment-only wakes with no new push or check changes`
        : 'because new commits were pushed directly to the branch outside this bot'
  return {
    kind: 'pause',
    reason,
    nextWatch: { ...watch, ...extra, awaitingBotPush: undefined, pausedReason: reason },
    handOffMessage: `Paused automatic PR watching on ${watch.pr} ${detail}. Reply here to resume.`
  }
}

const wake = (nextWatch: AutomationPrWatch, deleteAfterRun?: true): BotPrWatchDecision =>
  deleteAfterRun ? { kind: 'wake', nextWatch, deleteAfterRun } : { kind: 'wake', nextWatch }

/** Explicit `watch-pr` (including one-shot waits) wins over auto-armed item watches; within a tier, newest active watch wins. */
export function resolveBotPrWatchOwner(
  automations: readonly BotPrWatchCandidate[],
  pr: string
): string | null {
  const target = pr.trim().toLowerCase()
  const list = automations.filter((e) => e.enabled && e.bot && watchedPrSubject(e, true) === target)
  const isExplicit = (a: BotPrWatchCandidate) =>
    Number(Boolean(a.once) || a.prWatch === undefined || a.prWatch.explicit === true)
  const recency = (a: BotPrWatchCandidate) =>
    Math.max(a.prWatch?.lastHumanActivityAt ?? 0, a.updatedAt, a.createdAt)
  list.sort(
    (a, b) => isExplicit(b) - isExplicit(a) || recency(b) - recency(a) || a.id.localeCompare(b.id)
  )
  return list[0]?.id ?? null
}

export function evaluateBotPrWatchEvent(input: {
  automation: BotPrWatchCandidate
  event: Pick<
    AutomationRunEvent,
    'source' | 'event' | 'actor' | 'text' | 'prHeadSha' | 'occurredAt'
  >
  prHeadSha?: string | null
  prIsDraft?: boolean | null
  settings: BotPrWatchSettings
  isSingleOwner: boolean
  now: number
}): BotPrWatchDecision {
  const { automation, event, prIsDraft, settings, isSingleOwner, now } = input
  const watch =
    automation.prWatch ??
    createInitialPrWatch({
      pr: watchedPrSubject(automation) ?? '',
      now: automation.createdAt,
      explicit: true
    })
  const stale = now - watch.lastHumanActivityAt > PR_WATCH_INACTIVITY_CUTOFF_MS

  if (watch.terminal) {
    return { kind: 'drop', reason: 'already_terminal', deleteWatch: true }
  }
  if (event.event === 'pr_merged' || event.event === 'pr_closed') {
    const reason = !isSingleOwner ? 'not_owner' : stale ? 'inactive_cutoff' : null
    return reason ? { kind: 'drop', reason, deleteWatch: true } : wake(watch, true)
  }
  if (watch.pausedReason || !isSingleOwner) {
    return { kind: 'drop', reason: watch.pausedReason ? 'already_paused' : 'not_owner' }
  }
  if (event.event === 'pr_ready') {
    return { kind: 'drop', reason: 'pr_ready_armed', nextWatch: { ...watch, commentOnlyWakes: 0 } }
  }
  if (!watch.explicit && prIsDraft === true) {
    return { kind: 'drop', reason: 'draft_pr' }
  }

  const headSha = event.prHeadSha ?? input.prHeadSha ?? undefined
  const headChanged =
    Boolean(headSha && watch.knownHeadSha) &&
    headSha!.toLowerCase() !== watch.knownHeadSha!.toLowerCase()
  if ((event.event === 'pr_pushed' || headChanged) && !watch.awaitingBotPush) {
    return pause(watch, 'human_takeover', headSha ? { knownHeadSha: headSha } : undefined)
  }
  const tracked: AutomationPrWatch =
    headSha && (headChanged || !watch.knownHeadSha || event.event === 'pr_pushed')
      ? {
          ...watch,
          knownHeadSha: headSha,
          awaitingBotPush: undefined,
          commentOnlyWakes: headChanged ? 0 : watch.commentOnlyWakes
        }
      : watch
  if (event.event === 'pr_pushed') {
    return {
      kind: 'drop',
      reason: 'bot_push_recorded',
      nextWatch: { ...tracked, awaitingBotPush: undefined }
    }
  }
  // 3-day cutoff scopes to conflict/merge/close so human review on a revived PR still wakes.
  if (event.event === 'pr_conflicted' && stale) {
    return { kind: 'drop', reason: 'inactive_cutoff' }
  }

  if (event.event === 'review' || event.event === 'review_comment' || event.event === 'comment') {
    const actor = event.actor?.trim() ?? ''
    const overrides = createBotAuthorOverrideSet(settings.prBotAuthorOverrides)
    if (actor.length > 0 && isBotPRComment({ author: actor } as PRComment, overrides)) {
      return { kind: 'drop', reason: 'review_bot' }
    }
    return tracked.commentOnlyWakes >= PR_WATCH_MAX_COMMENT_ONLY_WAKES
      ? pause(tracked, 'comment_cap')
      : wake({ ...tracked, awaitingBotPush: true, commentOnlyWakes: tracked.commentOnlyWakes + 1 })
  }

  const ciFailure =
    event.event === 'ci_failed' ||
    (event.event === 'ci_finished' &&
      typeof event.text === 'string' &&
      CI_FAILURE_RE.test(event.text))
  const ciPass = event.event === 'ci_passed' || (event.event === 'ci_finished' && !ciFailure)
  const base: AutomationPrWatch = { ...tracked, commentOnlyWakes: 0 }
  if (ciFailure || event.event === 'pr_conflicted') {
    return tracked.ciConflictCycles >= PR_WATCH_MAX_CI_CONFLICT_CYCLES
      ? pause(base, 'ci_conflict_cap')
      : wake({ ...base, awaitingBotPush: true, ciConflictCycles: tracked.ciConflictCycles + 1 })
  }
  return wake({ ...base, awaitingBotPush: undefined, ...(ciPass ? { ciConflictCycles: 0 } : {}) })
}
