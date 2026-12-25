import { describe, expect, it } from 'vitest'
import { evaluateBotPrWatchEvent, preDraftRejection } from './bot-pr-watch-policy'
import {
  PR_WATCH_INACTIVITY_CUTOFF_MS,
  PR_WATCH_MAX_CI_CONFLICT_CYCLES,
  type BotPrWatchRecord
} from './bot-pr-watch-triggers'

const NOW = 1_700_000_000_000

function watch(overrides: Partial<BotPrWatchRecord> = {}): BotPrWatchRecord {
  return {
    botId: 'bot-a',
    prSubject: 'acme/app#42',
    itemUid: 'item-1',
    chatId: 'chat-1',
    pausedReason: null,
    ciCycles: 0,
    commentWakes: 0,
    headSha: 'aaa111',
    awaitingPush: false,
    draft: false,
    draftCheckedAt: null,
    ownerEventId: 1,
    scannedEventId: 1,
    humanAt: NOW,
    lastEventAt: 0,
    lastKey: null,
    createdAt: NOW - 10_000,
    updatedAt: NOW - 1_000,
    ...overrides
  }
}

describe('bot-pr-watch policy and trigger routing', () => {
  it('rejects review-bot comments BEFORE Draft lookup, fails closed on unknown Draft, and enforces Draft/paused on pr_closed', () => {
    const unknownDraft = watch({ draft: null })
    expect(
      preDraftRejection({
        watch: unknownDraft,
        event: { event: 'comment', actor: 'dependabot[bot]', occurredAt: NOW },
        settings: {},
        isSingleOwner: true,
        now: NOW
      })
    ).toEqual({ kind: 'drop', reason: 'review_bot' })

    expect(
      preDraftRejection({
        watch: unknownDraft,
        event: { event: 'review_comment', actor: 'custom-ci-reviewer', occurredAt: NOW },
        settings: { prBotAuthorOverrides: ['custom-ci-reviewer'] },
        isSingleOwner: true,
        now: NOW
      })
    ).toEqual({ kind: 'drop', reason: 'review_bot' })

    expect(
      evaluateBotPrWatchEvent({
        watch: unknownDraft,
        event: { event: 'ci_failed', occurredAt: NOW },
        prIsDraft: null,
        settings: {},
        isSingleOwner: true,
        now: NOW
      })
    ).toEqual({ kind: 'drop', reason: 'draft_unknown' })

    // Unknown current Draft state ALWAYS fails closed even when cached watch.draft is false.
    for (const ev of ['ci_failed', 'comment'] as const) {
      expect(
        evaluateBotPrWatchEvent({
          watch: watch({ draft: false }),
          event: { event: ev, actor: 'alice', occurredAt: NOW },
          prIsDraft: null,
          settings: {},
          isSingleOwner: true,
          now: NOW
        })
      ).toEqual({ kind: 'drop', reason: 'draft_unknown' })
    }
    expect(
      evaluateBotPrWatchEvent({
        watch: watch({ draft: false }),
        event: { event: 'pr_closed', occurredAt: NOW },
        prIsDraft: null,
        settings: {},
        isSingleOwner: true,
        now: NOW
      })
    ).toEqual({ kind: 'drop', reason: 'draft_unknown', markTerminal: 'closed' })

    // Closing a Draft PR (whether watch.draft is null or stale-false) fails closed with markTerminal='closed'.
    expect(
      evaluateBotPrWatchEvent({
        watch: watch({ draft: null }),
        event: { event: 'pr_closed', occurredAt: NOW },
        prIsDraft: true,
        settings: {},
        isSingleOwner: true,
        now: NOW
      })
    ).toEqual({ kind: 'drop', reason: 'draft_pr', markTerminal: 'closed' })
    expect(
      evaluateBotPrWatchEvent({
        watch: watch({ draft: false }),
        event: { event: 'pr_closed', occurredAt: NOW },
        prIsDraft: true,
        settings: {},
        isSingleOwner: true,
        now: NOW
      })
    ).toEqual({ kind: 'drop', reason: 'draft_pr', markTerminal: 'closed' })
    expect(
      evaluateBotPrWatchEvent({
        watch: watch({ draft: null }),
        event: { event: 'pr_closed', occurredAt: NOW },
        prIsDraft: null,
        settings: {},
        isSingleOwner: true,
        now: NOW
      })
    ).toEqual({ kind: 'drop', reason: 'draft_unknown', markTerminal: 'closed' })

    // Authoritative prIsDraft=false overrides stale cached draft=true on pr_closed.
    expect(
      evaluateBotPrWatchEvent({
        watch: watch({ draft: true }),
        event: { event: 'pr_closed', occurredAt: NOW },
        prIsDraft: false,
        settings: {},
        isSingleOwner: true,
        now: NOW
      })
    ).toEqual({
      kind: 'wake',
      patch: { updatedAt: NOW, lastEventAt: NOW },
      markTerminal: 'closed'
    })

    // Paused watch never wakes on pr_merged/pr_closed even if isSingleOwner=true.
    expect(
      evaluateBotPrWatchEvent({
        watch: watch({ pausedReason: 'human_takeover' }),
        event: { event: 'pr_merged', occurredAt: NOW },
        prIsDraft: false,
        settings: {},
        isSingleOwner: true,
        now: NOW
      })
    ).toEqual({ kind: 'drop', reason: 'already_paused', markTerminal: 'merged' })

    // pr_ready arms a Draft PR without waking.
    expect(
      evaluateBotPrWatchEvent({
        watch: watch({ draft: true, draftCheckedAt: NOW - 1000, commentWakes: 3 }),
        event: { event: 'pr_ready', occurredAt: NOW },
        prIsDraft: null,
        settings: {},
        isSingleOwner: true,
        now: NOW
      })
    ).toEqual({
      kind: 'drop',
      reason: 'pr_ready_armed',
      patch: {
        commentWakes: 0,
        draft: false,
        draftCheckedAt: null,
        lastEventAt: NOW,
        updatedAt: NOW
      }
    })
  })

  it('enforces CI/conflict cycle cap (3), comment cap (10), resets on fresh ci_passed, and ignores delayed out-of-order ci_passed', () => {
    let w = watch()
    for (let i = 0; i < PR_WATCH_MAX_CI_CONFLICT_CYCLES; i++) {
      const d = evaluateBotPrWatchEvent({
        watch: w,
        event: {
          event: i % 2 === 0 ? 'ci_failed' : 'pr_conflicted',
          occurredAt: NOW + (i + 1) * 1000
        },
        prIsDraft: false,
        settings: {},
        isSingleOwner: true,
        now: NOW + (i + 1) * 1000
      })
      expect(d.kind).toBe('wake')
      w = { ...w, ...(d.kind === 'wake' ? d.patch : {}) }
    }
    expect(w.ciCycles).toBe(3)
    expect(w.lastEventAt).toBe(NOW + 3000)

    // Delayed out-of-order ci_passed from before lastEventAt must NOT reset ciCycles or overwrite headSha.
    expect(
      evaluateBotPrWatchEvent({
        watch: w,
        event: { event: 'ci_passed', prHeadSha: 'oldsha', occurredAt: NOW + 1500 },
        prIsDraft: false,
        settings: {},
        isSingleOwner: true,
        now: NOW + 4000
      })
    ).toEqual({ kind: 'drop', reason: 'stale_event' })

    // 4th failure pauses with handoff note.
    const paused = evaluateBotPrWatchEvent({
      watch: w,
      event: { event: 'ci_failed', occurredAt: NOW + 4000 },
      prIsDraft: false,
      settings: {},
      isSingleOwner: true,
      now: NOW + 4000
    })
    expect(paused).toMatchObject({ kind: 'pause', reason: 'ci_conflict_cap' })

    // Fresh ci_passed resets ciCycles back to 0.
    const passed = evaluateBotPrWatchEvent({
      watch: w,
      event: { event: 'ci_passed', occurredAt: NOW + 4000 },
      prIsDraft: false,
      settings: {},
      isSingleOwner: true,
      now: NOW + 4000
    })
    expect(passed).toMatchObject({ kind: 'wake', patch: { ciCycles: 0, awaitingPush: false } })

    // 10 comment-only wakes succeed (9 already recorded -> 10th wakes); 11th (10 already recorded) pauses.
    expect(
      evaluateBotPrWatchEvent({
        watch: watch({ commentWakes: 9 }),
        event: { event: 'comment', actor: 'alice', occurredAt: NOW + 4500 },
        prIsDraft: false,
        settings: {},
        isSingleOwner: true,
        now: NOW + 4500
      })
    ).toMatchObject({ kind: 'wake', patch: { commentWakes: 10, awaitingPush: true } })
    expect(
      evaluateBotPrWatchEvent({
        watch: watch({ commentWakes: 10 }),
        event: { event: 'comment', actor: 'alice', occurredAt: NOW + 5000 },
        prIsDraft: false,
        settings: {},
        isSingleOwner: true,
        now: NOW + 5000
      })
    ).toMatchObject({ kind: 'pause', reason: 'comment_cap' })
  })

  it('distinguishes human takeover pushes from bot pushes (including SHA-less bot pushes) and enforces 3-day cutoff', () => {
    const botPush = evaluateBotPrWatchEvent({
      watch: watch({ awaitingPush: true, headSha: 'aaa111', commentWakes: 4 }),
      event: { event: 'pr_pushed', prHeadSha: 'bbb222', occurredAt: NOW },
      prIsDraft: false,
      settings: {},
      isSingleOwner: true,
      now: NOW
    })
    expect(botPush).toMatchObject({
      kind: 'drop',
      reason: 'bot_push_recorded',
      patch: { headSha: 'bbb222', awaitingPush: false, commentWakes: 0 }
    })

    // Bot push without SHA clears stale headSha so the subsequent CI event's new SHA does NOT false-pause.
    const shaLessBotPush = evaluateBotPrWatchEvent({
      watch: watch({ awaitingPush: true, headSha: 'aaa111', commentWakes: 3 }),
      event: { event: 'pr_pushed', occurredAt: NOW + 10 },
      prIsDraft: false,
      settings: {},
      isSingleOwner: true,
      now: NOW + 10
    })
    expect(shaLessBotPush).toMatchObject({
      kind: 'drop',
      reason: 'bot_push_recorded',
      patch: { headSha: null, awaitingPush: false, commentWakes: 0 }
    })
    const nextCi = evaluateBotPrWatchEvent({
      watch: {
        ...watch({ awaitingPush: true, headSha: 'aaa111' }),
        ...(shaLessBotPush.kind === 'drop' ? shaLessBotPush.patch : {})
      },
      event: { event: 'ci_failed', prHeadSha: 'bbb222', occurredAt: NOW + 20 },
      prIsDraft: false,
      settings: {},
      isSingleOwner: true,
      now: NOW + 20
    })
    expect(nextCi).toMatchObject({ kind: 'wake', patch: { headSha: 'bbb222' } })

    // External push pauses for human takeover.
    expect(
      evaluateBotPrWatchEvent({
        watch: watch({ awaitingPush: false, headSha: 'bbb222' }),
        event: { event: 'pr_pushed', prHeadSha: 'ccc333', occurredAt: NOW + 30 },
        prIsDraft: false,
        settings: {},
        isSingleOwner: true,
        now: NOW + 30
      })
    ).toMatchObject({ kind: 'pause', reason: 'human_takeover' })

    const staleNow = NOW + PR_WATCH_INACTIVITY_CUTOFF_MS + 1000
    expect(
      evaluateBotPrWatchEvent({
        watch: watch(),
        event: { event: 'pr_conflicted', occurredAt: staleNow },
        prIsDraft: false,
        settings: {},
        isSingleOwner: true,
        now: staleNow
      })
    ).toEqual({ kind: 'drop', reason: 'inactive_cutoff' })
    expect(
      evaluateBotPrWatchEvent({
        watch: watch(),
        event: { event: 'pr_merged', occurredAt: staleNow },
        prIsDraft: false,
        settings: {},
        isSingleOwner: true,
        now: staleNow
      })
    ).toEqual({ kind: 'drop', reason: 'inactive_cutoff', markTerminal: 'merged' })
  })
})
