import { describe, expect, it } from 'vitest'
import { CONNECTOR_CLIENT_LIMITS } from '../../shared/connectors/connector-cloud-contract'
import { evaluateBotPrWatchEvent, preDraftRejection } from './bot-pr-watch-policy'
import {
  buildBotPrWatchTriggers,
  normalizePrWatchSubject,
  parseBotPrWatchTriggerId,
  PR_WATCH_INACTIVITY_CUTOFF_MS,
  PR_WATCH_MAX_CI_CONFLICT_CYCLES,
  PR_WATCH_MAX_COMMENT_ONLY_WAKES,
  resolveBotPrWatchOwner,
  SHARED_PR_EVENTS,
  watchedExplicitPrSubject,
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
    lastKey: null,
    createdAt: NOW - 10_000,
    updatedAt: NOW - 1_000,
    ...overrides
  }
}

describe('bot-pr-watch policy and trigger routing', () => {
  it('enforces single-owner priority (explicit watch-pr > newest human activity > botId)', () => {
    const older = watch({ botId: 'bot-a', humanAt: NOW - 5_000, updatedAt: NOW - 5_000 })
    const newer = watch({ botId: 'bot-b', humanAt: NOW, updatedAt: NOW })
    expect(resolveBotPrWatchOwner([older, newer], false)?.botId).toBe('bot-b')
    expect(resolveBotPrWatchOwner([older, newer], true)).toBeNull()
    expect(
      watchedExplicitPrSubject({
        enabled: true,
        bot: { botId: 'bot-a', runsIn: 'chat', resultsTo: 'chat' },
        once: { by: NOW + 60_000 },
        dtstart: Date.UTC(9999, 0, 1),
        on: [{ id: 't1', source: 'github', event: 'ci_failed', subject: 'Acme/App#42' }]
      })
    ).toBe('acme/app#42')
  })

  it('rejects review-bot comments BEFORE Draft lookup and fails closed when Draft is unknown', () => {
    const unknownDraft = watch({ draft: null })
    const pre = preDraftRejection({
      watch: unknownDraft,
      event: { event: 'comment', actor: 'dependabot[bot]', occurredAt: NOW },
      settings: {},
      isSingleOwner: true,
      now: NOW
    })
    expect(pre).toEqual({ kind: 'drop', reason: 'review_bot' })

    const customBot = preDraftRejection({
      watch: unknownDraft,
      event: { event: 'review_comment', actor: 'custom-ci-reviewer', occurredAt: NOW },
      settings: { prBotAuthorOverrides: ['custom-ci-reviewer'] },
      isSingleOwner: true,
      now: NOW
    })
    expect(customBot).toEqual({ kind: 'drop', reason: 'review_bot' })

    // Unknown Draft fails closed so lookup timeouts never start automatic fix cycles on Draft PRs.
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
      patch: { commentWakes: 0, draft: false, draftCheckedAt: null, updatedAt: NOW }
    })
  })

  it('enforces CI/conflict cycle cap (3), comment cap (10), and resets CI cycles on ci_passed', () => {
    let w = watch()
    for (let i = 0; i < PR_WATCH_MAX_CI_CONFLICT_CYCLES; i++) {
      const d = evaluateBotPrWatchEvent({
        watch: w,
        event: { event: i % 2 === 0 ? 'ci_failed' : 'pr_conflicted', occurredAt: NOW + i },
        prIsDraft: false,
        settings: {},
        isSingleOwner: true,
        now: NOW + i
      })
      expect(d.kind).toBe('wake')
      w = { ...w, ...(d.kind === 'wake' ? d.patch : {}) }
    }
    expect(w.ciCycles).toBe(3)

    // 4th failure pauses with handoff note.
    const paused = evaluateBotPrWatchEvent({
      watch: w,
      event: { event: 'ci_failed', occurredAt: NOW + 10 },
      prIsDraft: false,
      settings: {},
      isSingleOwner: true,
      now: NOW + 10
    })
    expect(paused.kind).toBe('pause')
    if (paused.kind === 'pause') {
      expect(paused.reason).toBe('ci_conflict_cap')
    }

    // ci_passed resets ciCycles back to 0.
    const passed = evaluateBotPrWatchEvent({
      watch: w,
      event: { event: 'ci_passed', occurredAt: NOW + 11 },
      prIsDraft: false,
      settings: {},
      isSingleOwner: true,
      now: NOW + 11
    })
    expect(passed.kind).toBe('wake')
    if (passed.kind === 'wake') {
      expect(passed.patch.ciCycles).toBe(0)
      expect(passed.patch.awaitingPush).toBe(false)
    }

    // 10 comment-only wakes succeed; 11th pauses with comment_cap.
    const atCap = watch({ commentWakes: PR_WATCH_MAX_COMMENT_ONLY_WAKES })
    const capDecision = evaluateBotPrWatchEvent({
      watch: atCap,
      event: { event: 'comment', actor: 'alice', occurredAt: NOW + 20 },
      prIsDraft: false,
      settings: {},
      isSingleOwner: true,
      now: NOW + 20
    })
    expect(capDecision.kind).toBe('pause')
    if (capDecision.kind === 'pause') {
      expect(capDecision.reason).toBe('comment_cap')
    }
  })

  it('distinguishes human takeover pushes from bot fix pushes and suppresses stale conflict/merge wakes', () => {
    // Bot fix push (awaitingPush: true) records SHA without pausing.
    const botPush = evaluateBotPrWatchEvent({
      watch: watch({ awaitingPush: true, headSha: 'aaa111' }),
      event: { event: 'pr_pushed', prHeadSha: 'bbb222', occurredAt: NOW },
      prIsDraft: false,
      settings: {},
      isSingleOwner: true,
      now: NOW
    })
    expect(botPush).toMatchObject({
      kind: 'drop',
      reason: 'bot_push_recorded',
      patch: { headSha: 'bbb222', awaitingPush: false }
    })

    // External push (awaitingPush: false) pauses for human takeover.
    const humanPush = evaluateBotPrWatchEvent({
      watch: watch({ awaitingPush: false, headSha: 'bbb222' }),
      event: { event: 'pr_pushed', prHeadSha: 'ccc333', occurredAt: NOW },
      prIsDraft: false,
      settings: {},
      isSingleOwner: true,
      now: NOW
    })
    expect(humanPush.kind).toBe('pause')
    if (humanPush.kind === 'pause') {
      expect(humanPush.reason).toBe('human_takeover')
    }

    // After 3-day cutoff, conflict and merge wakes are suppressed (merge still marks terminal),
    // while a human comment on a revived PR still wakes.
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
    expect(
      evaluateBotPrWatchEvent({
        watch: watch(),
        event: { event: 'comment', actor: 'alice', occurredAt: staleNow },
        prIsDraft: false,
        settings: {},
        isSingleOwner: true,
        now: staleNow
      }).kind
    ).toBe('wake')
  })

  it('keeps 11+ and 60+ watched PRs within Connector Hello maxHelloTriggers via repo/bot-level routing', () => {
    const bots = [{ id: 'bot-a', paused: false, github: {} }]
    const eleven = Array.from({ length: 11 }, (_, i) =>
      watch({ prSubject: `acme/app#${i + 1}`, updatedAt: NOW + i })
    )
    const triggers11 = buildBotPrWatchTriggers(
      eleven,
      bots,
      CONNECTOR_CLIENT_LIMITS.maxHelloTriggers,
      true
    )
    // 8 shared repo rules + 11 * 2 state rules = 30 (well under 100!).
    expect(triggers11).toHaveLength(SHARED_PR_EVENTS.length + 11 * 2)
    expect(
      triggers11
        .slice(0, 8)
        .every((t) => t.source === 'github' && t.in?.[0] === 'acme/app' && !t.subject)
    ).toBe(true)

    // 60 PRs across 12 repos (> maxTriggerPlaces=10): omits `in` on shared rules, budgets state rules cleanly at 100!
    const sixty = Array.from({ length: 60 }, (_, i) =>
      watch({ prSubject: `acme/repo-${i % 12}#${i + 1}`, updatedAt: NOW + i })
    )
    const triggers60 = buildBotPrWatchTriggers(
      sixty,
      bots,
      CONNECTOR_CLIENT_LIMITS.maxHelloTriggers,
      true
    )
    expect(triggers60).toHaveLength(CONNECTOR_CLIENT_LIMITS.maxHelloTriggers)
    expect(triggers60.slice(0, 8).every((t) => t.source === 'github' && t.in === undefined)).toBe(
      true
    )
    // Newest PR (#60) gets state rules ahead of oldest PR (#1).
    expect(triggers60.some((t) => t.id === 'bpw-s:ci_passed:acme/repo-11#60')).toBe(true)
    expect(triggers60.some((t) => t.id === 'bpw-s:ci_passed:acme/repo-0#1')).toBe(false)

    expect(parseBotPrWatchTriggerId('bpw:ci_failed')).toEqual({ event: 'ci_failed' })
    expect(parseBotPrWatchTriggerId('bpw-s:pr_conflicted:acme/app#42')).toEqual({
      event: 'pr_conflicted',
      subject: 'acme/app#42'
    })
    expect(normalizePrWatchSubject('https://github.com/Acme/App/pull/99/files')).toBe('acme/app#99')
  })
})
