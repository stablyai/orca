// Pure admission policy for persistent bot PR watches (caps, Draft fail-closed, ordering, takeover).
import {
  isPrWatchEventEnabled,
  type PrWatchSettings
} from '../../shared/settings/pr-watch-settings'
import { createBotAuthorOverrideSet } from '../../shared/source-control/review-comments/pr-bot-author-overrides'
import { isBotPRComment } from '../../shared/source-control/review-comments/pr-comment-audience'
import {
  isWatchTerminal,
  PR_WATCH_INACTIVITY_CUTOFF_MS,
  PR_WATCH_MAX_CI_CONFLICT_CYCLES,
  PR_WATCH_MAX_COMMENT_ONLY_WAKES,
  type BotPrWatchEventKind,
  type BotPrWatchPatch,
  type BotPrWatchRecord,
  type BotPrWatchSafetyPause
} from './bot-pr-watch-triggers'

export type BotPrWatchSettings = {
  readonly prBotAuthorOverrides?: readonly string[]
  readonly prWatch?: PrWatchSettings
}
export type BotPrWatchEventInput = {
  event: BotPrWatchEventKind
  actor?: string
  prHeadSha?: string | null
  occurredAt: number
}
export type BotPrWatchDecision =
  | { kind: 'wake'; patch: BotPrWatchPatch; markTerminal?: 'merged' | 'closed' }
  | { kind: 'drop'; reason: string; patch?: BotPrWatchPatch; markTerminal?: 'merged' | 'closed' }
  | {
      kind: 'pause'
      reason: BotPrWatchSafetyPause
      patch: BotPrWatchPatch
      handOffMessage: string
    }

const DETAIL: Record<BotPrWatchSafetyPause, string> = {
  ci_conflict_cap: `after ${PR_WATCH_MAX_CI_CONFLICT_CYCLES} automatic CI/conflict fix cycles without human input`,
  comment_cap: `after ${PR_WATCH_MAX_COMMENT_ONLY_WAKES} consecutive comment-only wakes with no new push or check changes`,
  human_takeover: 'because new commits were pushed directly to the branch outside this bot'
}
const pause = (
  pr: string,
  reason: BotPrWatchSafetyPause,
  now: number,
  extra?: BotPrWatchPatch
): BotPrWatchDecision => ({
  kind: 'pause',
  reason,
  patch: { ...extra, awaitingPush: false, pausedReason: reason, updatedAt: now },
  handOffMessage: `Paused automatic PR watching on ${pr} ${DETAIL[reason]}. Reply here to resume.`
})
const isComment = (e: BotPrWatchEventKind) =>
  e === 'review' || e === 'review_comment' || e === 'comment'

/** Cheap pre-Draft rejection gate so ignored events (including review-bot comments) never spawn `gh api`. */
export function preDraftRejection(i: {
  watch: BotPrWatchRecord
  event: BotPrWatchEventInput
  settings: BotPrWatchSettings
  isSingleOwner: boolean
  now: number
}): BotPrWatchDecision | null {
  const { watch: w, event: e, settings, isSingleOwner, now } = i
  if (isWatchTerminal(w)) {
    return { kind: 'drop', reason: 'already_terminal' }
  }
  const stale = now - w.humanAt > PR_WATCH_INACTIVITY_CUTOFF_MS
  const modeOff = settings.prWatch !== undefined && settings.prWatch.mode !== 'wake'
  if (e.event === 'pr_merged' || e.event === 'pr_closed') {
    const markTerminal = e.event === 'pr_merged' ? 'merged' : 'closed'
    if (modeOff) {
      return { kind: 'drop', reason: 'mode_not_wake', markTerminal }
    }
    if (!isPrWatchEventEnabled(settings.prWatch, e.event)) {
      return { kind: 'drop', reason: 'event_disabled', markTerminal }
    }
    if (w.pausedReason) {
      return { kind: 'drop', reason: 'already_paused', markTerminal }
    }
    if (!isSingleOwner || stale) {
      return {
        kind: 'drop',
        reason: !isSingleOwner ? 'not_owner' : 'inactive_cutoff',
        markTerminal
      }
    }
    if (e.event === 'pr_merged') {
      return {
        kind: 'wake',
        patch: { updatedAt: now, lastEventAt: Math.max(w.lastEventAt, e.occurredAt) },
        markTerminal
      }
    }
    // pr_closed falls through so authoritative prIsDraft overrides stale cached draft state.
    return null
  }
  // Keep pr_pushed tracking active in show/off so awaitingPush clears and human pushes still pause (pr_pushed never wakes).
  if (modeOff && e.event !== 'pr_pushed') {
    return { kind: 'drop', reason: 'mode_not_wake' }
  }
  if (w.pausedReason || !isSingleOwner) {
    return { kind: 'drop', reason: w.pausedReason ? 'already_paused' : 'not_owner' }
  }
  if (e.occurredAt < w.lastEventAt) {
    return { kind: 'drop', reason: 'stale_event' }
  }
  if (e.event === 'pr_ready') {
    const chg = w.commentWakes !== 0 || w.draft !== false || w.draftCheckedAt !== null
    return {
      kind: 'drop',
      reason: 'pr_ready_armed',
      ...(chg
        ? {
            patch: {
              commentWakes: 0,
              draft: false,
              draftCheckedAt: null,
              lastEventAt: e.occurredAt,
              updatedAt: now
            }
          }
        : {})
    }
  }
  if (isComment(e.event)) {
    const isBot = Boolean(
      e.actor?.trim() &&
      isBotPRComment(
        { id: 0, author: e.actor.trim(), authorAvatarUrl: '', body: '', createdAt: '', url: '' },
        createBotAuthorOverrideSet(settings.prBotAuthorOverrides)
      )
    )
    if (isBot) {
      if (settings.prWatch?.events.reviewBotComments !== true) {
        return { kind: 'drop', reason: 'review_bot' }
      }
    } else if (!isPrWatchEventEnabled(settings.prWatch, e.event)) {
      return { kind: 'drop', reason: 'event_disabled' }
    }
  } else if (!isPrWatchEventEnabled(settings.prWatch, e.event)) {
    return { kind: 'drop', reason: 'event_disabled' }
  }
  if (e.event === 'pr_conflicted' && stale) {
    return { kind: 'drop', reason: 'inactive_cutoff' }
  }
  if (
    e.event === 'pr_pushed' &&
    e.prHeadSha &&
    w.headSha?.toLowerCase() === e.prHeadSha.toLowerCase()
  ) {
    return { kind: 'drop', reason: 'push_already_recorded' }
  }
  return null
}

export function evaluateBotPrWatchEvent(i: {
  watch: BotPrWatchRecord
  event: BotPrWatchEventInput
  prIsDraft: boolean | null
  settings: BotPrWatchSettings
  isSingleOwner: boolean
  now: number
}): BotPrWatchDecision {
  const pre = preDraftRejection(i)
  if (pre) {
    return pre
  }
  const { watch: w, event: e, prIsDraft: draft, now } = i
  const lastEventAt = Math.max(w.lastEventAt, e.occurredAt)
  if (e.event === 'pr_closed') {
    return draft !== false
      ? {
          kind: 'drop',
          reason: draft === true ? 'draft_pr' : 'draft_unknown',
          markTerminal: 'closed'
        }
      : { kind: 'wake', patch: { updatedAt: now, lastEventAt }, markTerminal: 'closed' }
  }
  if (draft !== false) {
    return draft === true
      ? {
          kind: 'drop',
          reason: 'draft_pr',
          ...(w.draft === true && w.draftCheckedAt === null
            ? {}
            : { patch: { draft: true, draftCheckedAt: null, updatedAt: now } })
        }
      : { kind: 'drop', reason: 'draft_unknown' }
  }
  const baseDraft: BotPrWatchPatch =
    w.draft === false && w.draftCheckedAt === null ? {} : { draft: false, draftCheckedAt: null }
  const sha = e.prHeadSha ?? null
  const changed = Boolean(sha && w.headSha && sha.toLowerCase() !== w.headSha.toLowerCase())
  if ((e.event === 'pr_pushed' || changed) && !w.awaitingPush) {
    return pause(w.prSubject, 'human_takeover', now, {
      ...baseDraft,
      lastEventAt,
      ...(sha ? { headSha: sha } : {})
    })
  }
  const tracked: BotPrWatchPatch = {
    ...baseDraft,
    lastEventAt,
    updatedAt: now,
    ...(sha && (changed || !w.headSha || e.event === 'pr_pushed')
      ? { headSha: sha, awaitingPush: false, commentWakes: changed ? 0 : w.commentWakes }
      : {})
  }
  if (e.event === 'pr_pushed') {
    // If bot push had no SHA, clear stale headSha so the next CI SHA seeds cleanly instead of pausing.
    return {
      kind: 'drop',
      reason: 'bot_push_recorded',
      patch: { ...tracked, headSha: sha, awaitingPush: false, commentWakes: 0 }
    }
  }
  if (isComment(e.event)) {
    const wakes = tracked.commentWakes ?? w.commentWakes
    return wakes >= PR_WATCH_MAX_COMMENT_ONLY_WAKES
      ? pause(w.prSubject, 'comment_cap', now, tracked)
      : { kind: 'wake', patch: { ...tracked, awaitingPush: true, commentWakes: wakes + 1 } }
  }
  if (e.event === 'ci_failed' || e.event === 'pr_conflicted') {
    return w.ciCycles >= PR_WATCH_MAX_CI_CONFLICT_CYCLES
      ? pause(w.prSubject, 'ci_conflict_cap', now, { ...tracked, commentWakes: 0 })
      : {
          kind: 'wake',
          patch: { ...tracked, commentWakes: 0, awaitingPush: true, ciCycles: w.ciCycles + 1 }
        }
  }
  return { kind: 'wake', patch: { ...tracked, commentWakes: 0, awaitingPush: false, ciCycles: 0 } }
}
