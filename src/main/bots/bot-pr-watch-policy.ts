import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import * as PrWatch from '../../shared/automations/automation-pr-watch'
import type { PRComment } from '../../shared/github/comments/comment-types'
import { createBotAuthorOverrideSet } from '../../shared/source-control/review-comments/pr-bot-author-overrides'
import { isBotPRComment } from '../../shared/source-control/review-comments/pr-comment-audience'

export type BotPrWatchCandidate = Pick<
  Automation,
  'id' | 'enabled' | 'bot' | 'on' | 'once' | 'dtstart' | 'createdAt' | 'updatedAt' | 'prWatch'
>
export type BotPrWatchSettings = { readonly prBotAuthorOverrides?: readonly string[] }
export type BotPrWatchDecision =
  | { kind: 'wake'; nextWatch: PrWatch.AutomationPrWatch; deleteAfterRun?: true }
  | { kind: 'drop'; reason: string; nextWatch?: PrWatch.AutomationPrWatch; deleteWatch?: true }
  | {
      kind: 'pause'
      reason: PrWatch.PrWatchPauseReason
      nextWatch: PrWatch.AutomationPrWatch
      handOffMessage: string
    }

const CI_FAILURE_RE = /\b(fail(?:ed|ure|ing)?|cancel(?:led|ed)|timed?\s*out|error)\b/i
const PAUSE_DETAIL: Record<PrWatch.PrWatchPauseReason, string> = {
  ci_conflict_cap: `after ${PrWatch.PR_WATCH_MAX_CI_CONFLICT_CYCLES} automatic CI/conflict fix cycles without human input`,
  comment_cap: `after ${PrWatch.PR_WATCH_MAX_COMMENT_ONLY_WAKES} consecutive comment-only wakes with no new push or check changes`,
  human_takeover: 'because new commits were pushed directly to the branch outside this bot'
}

const pause = (
  w: PrWatch.AutomationPrWatch,
  reason: PrWatch.PrWatchPauseReason,
  extra?: Partial<PrWatch.AutomationPrWatch>
): BotPrWatchDecision => ({
  kind: 'pause',
  reason,
  nextWatch: {
    ...w,
    ...extra,
    active: undefined,
    awaitingBotPush: undefined,
    pausedReason: reason
  },
  handOffMessage: `Paused automatic PR watching on ${w.pr} ${PAUSE_DETAIL[reason]}. Reply here to resume.`
})

const wake = (nextWatch: PrWatch.AutomationPrWatch, deleteAfterRun?: true): BotPrWatchDecision =>
  deleteAfterRun ? { kind: 'wake', nextWatch, deleteAfterRun } : { kind: 'wake', nextWatch }

/** Explicit `watch-pr` (including one-shot waits) wins over auto-armed item watches; newest active wins tie-break. */
export function resolveBotPrWatchOwner(
  automations: readonly BotPrWatchCandidate[],
  pr: string
): string | null {
  const target = pr.trim().toLowerCase()
  const list = automations.filter(
    (e) =>
      (e.enabled || PrWatch.isActiveManagedPrWatch(e)) &&
      e.bot &&
      PrWatch.watchedPrSubject(e, true) === target
  )
  const exp = (a: BotPrWatchCandidate) =>
    Number(Boolean(a.once || !a.prWatch || a.prWatch.explicit))
  const ts = (a: BotPrWatchCandidate) =>
    Math.max(a.prWatch?.lastHumanActivityAt ?? 0, a.updatedAt, a.createdAt)
  list.sort((a, b) => exp(b) - exp(a) || ts(b) - ts(a) || a.id.localeCompare(b.id))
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
  const { automation, event, settings, isSingleOwner, now } = input
  const w =
    automation.prWatch ??
    PrWatch.createInitialPrWatch({
      pr: PrWatch.watchedPrSubject(automation) ?? '',
      now: automation.createdAt,
      explicit: true
    })
  const stale = now - w.lastHumanActivityAt > PrWatch.PR_WATCH_INACTIVITY_CUTOFF_MS

  if (w.terminal) {
    return { kind: 'drop', reason: 'already_terminal', deleteWatch: true }
  }
  if (event.event === 'pr_merged' || event.event === 'pr_closed') {
    const reason = !isSingleOwner ? 'not_owner' : stale ? 'inactive_cutoff' : null
    return reason ? { kind: 'drop', reason, deleteWatch: true } : wake(w, true)
  }
  if (w.pausedReason || !isSingleOwner) {
    return { kind: 'drop', reason: w.pausedReason ? 'already_paused' : 'not_owner' }
  }
  if (event.event === 'pr_ready') {
    return {
      kind: 'drop',
      reason: 'pr_ready_armed',
      ...(w.commentOnlyWakes !== 0 || w.prDraft !== false
        ? { nextWatch: { ...w, commentOnlyWakes: 0, prDraft: false } }
        : {})
    }
  }
  const draft = input.prIsDraft ?? w.prDraft ?? null
  if (!w.explicit && draft === true) {
    return {
      kind: 'drop',
      reason: 'draft_pr',
      ...(w.prDraft === true ? {} : { nextWatch: { ...w, prDraft: true } })
    }
  }

  const sha = event.prHeadSha ?? input.prHeadSha ?? undefined
  const sameSha =
    Boolean(sha && w.knownHeadSha) && sha!.toLowerCase() === w.knownHeadSha!.toLowerCase()
  const changed = Boolean(sha && w.knownHeadSha) && !sameSha
  if (event.event === 'pr_pushed' && sameSha) {
    return { kind: 'drop', reason: 'push_already_recorded' }
  }
  if ((event.event === 'pr_pushed' || changed) && !w.awaitingBotPush) {
    return pause(w, 'human_takeover', sha ? { knownHeadSha: sha } : undefined)
  }
  const tracked: PrWatch.AutomationPrWatch = {
    ...w,
    ...(draft !== null && w.prDraft !== draft ? { prDraft: draft } : {}),
    ...(sha && (changed || !w.knownHeadSha || event.event === 'pr_pushed')
      ? {
          knownHeadSha: sha,
          awaitingBotPush: undefined,
          commentOnlyWakes: changed ? 0 : w.commentOnlyWakes
        }
      : {})
  }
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
    if (
      actor &&
      isBotPRComment(
        { author: actor } as PRComment,
        createBotAuthorOverrideSet(settings.prBotAuthorOverrides)
      )
    ) {
      return { kind: 'drop', reason: 'review_bot' }
    }
    return tracked.commentOnlyWakes >= PrWatch.PR_WATCH_MAX_COMMENT_ONLY_WAKES
      ? pause(tracked, 'comment_cap')
      : wake({ ...tracked, awaitingBotPush: true, commentOnlyWakes: tracked.commentOnlyWakes + 1 })
  }

  const ciFail =
    event.event === 'ci_failed' ||
    (event.event === 'ci_finished' &&
      typeof event.text === 'string' &&
      CI_FAILURE_RE.test(event.text))
  const ciPass = event.event === 'ci_passed' || (event.event === 'ci_finished' && !ciFail)
  const base: PrWatch.AutomationPrWatch = { ...tracked, commentOnlyWakes: 0 }
  if (ciFail || event.event === 'pr_conflicted') {
    return tracked.ciConflictCycles >= PrWatch.PR_WATCH_MAX_CI_CONFLICT_CYCLES
      ? pause(base, 'ci_conflict_cap')
      : wake({ ...base, awaitingBotPush: true, ciConflictCycles: tracked.ciConflictCycles + 1 })
  }
  return wake({ ...base, awaitingBotPush: undefined, ...(ciPass ? { ciConflictCycles: 0 } : {}) })
}
