import { describe, expect, it } from 'vitest'
import {
  EVENT_ONLY_SCHEDULE,
  type AutomationRunEvent
} from '../../shared/automation-event-triggers'
import {
  PR_WATCH_INACTIVITY_CUTOFF_MS,
  PR_WATCH_MAX_CI_CONFLICT_CYCLES,
  PR_WATCH_MAX_COMMENT_ONLY_WAKES,
  createInitialPrWatch,
  type AutomationPrWatch
} from '../../shared/automations/automation-pr-watch'
import {
  evaluateBotPrWatchEvent,
  resolveBotPrWatchOwner,
  type BotPrWatchCandidate
} from './bot-pr-watch-policy'

const NOW = Date.parse('2026-12-03T20:00:00Z')
const PR = 'stablyai/orca#1199'

function watchAutomation(
  id: string,
  overrides: Partial<BotPrWatchCandidate> & { prWatch?: AutomationPrWatch } = {}
): BotPrWatchCandidate {
  return {
    id,
    enabled: true,
    bot: { botId: `bot-${id}`, runsIn: 'chat', resultsTo: 'chat' },
    on: [{ id: 't1', source: 'github', event: 'ci_failed', subject: PR }],
    dtstart: EVENT_ONLY_SCHEDULE.dtstart,
    createdAt: NOW - 10_000,
    updatedAt: NOW - 10_000,
    prWatch: createInitialPrWatch({ pr: PR, now: NOW - 10_000, itemUid: 'item-1' }),
    ...overrides
  }
}

function ghEvent(
  event: AutomationRunEvent['event'],
  extra: Partial<Pick<AutomationRunEvent, 'actor' | 'text' | 'prHeadSha' | 'occurredAt'>> = {}
) {
  return {
    source: 'github' as const,
    event,
    occurredAt: NOW,
    ...extra
  }
}

describe('bot-pr-watch-policy', () => {
  it('routes strictly to one owner: explicit watch-pr beats auto-armed, newest wins tie-break', () => {
    const olderAuto = watchAutomation('auto-old', {
      prWatch: createInitialPrWatch({ pr: PR, now: NOW - 60_000, itemUid: 'item-a' })
    })
    const newerAuto = watchAutomation('auto-new', {
      prWatch: createInitialPrWatch({ pr: PR, now: NOW - 5_000, itemUid: 'item-b' })
    })
    expect(resolveBotPrWatchOwner([olderAuto, newerAuto], PR)).toBe('auto-new')

    const explicitWatch = watchAutomation('explicit-1', {
      prWatch: createInitialPrWatch({ pr: PR, now: NOW - 120_000, explicit: true })
    })
    expect(resolveBotPrWatchOwner([olderAuto, newerAuto, explicitWatch], PR)).toBe('explicit-1')
  })

  it('caps automatic CI/conflict fix cycles at 3 and resets on ci_passed', () => {
    let automation = watchAutomation('w1')
    for (let cycle = 1; cycle <= PR_WATCH_MAX_CI_CONFLICT_CYCLES; cycle++) {
      const res = evaluateBotPrWatchEvent({
        automation,
        event: ghEvent(cycle === 2 ? 'pr_conflicted' : 'ci_failed'),
        settings: {},
        isSingleOwner: true,
        now: NOW
      })
      expect(res.kind).toBe('wake')
      if (res.kind === 'wake') {
        expect(res.nextWatch.ciConflictCycles).toBe(cycle)
        automation = { ...automation, prWatch: res.nextWatch }
      }
    }

    const fourth = evaluateBotPrWatchEvent({
      automation,
      event: ghEvent('ci_failed'),
      settings: {},
      isSingleOwner: true,
      now: NOW
    })
    expect(fourth.kind).toBe('pause')
    if (fourth.kind === 'pause') {
      expect(fourth.reason).toBe('ci_conflict_cap')
      expect(fourth.nextWatch.pausedReason).toBe('ci_conflict_cap')
    }

    const passed = evaluateBotPrWatchEvent({
      automation,
      event: ghEvent('ci_passed'),
      settings: {},
      isSingleOwner: true,
      now: NOW
    })
    expect(passed.kind).toBe('wake')
    if (passed.kind === 'wake') {
      expect(passed.nextWatch.ciConflictCycles).toBe(0)
      expect(passed.nextWatch.noCiFallbackAt).toBeUndefined()
    }
  })

  it('skips Draft PRs on auto-armed watches, wakes explicit watches, and arms fallback on pr_ready', () => {
    const autoWatch = watchAutomation('auto')
    const skipped = evaluateBotPrWatchEvent({
      automation: autoWatch,
      event: ghEvent('ci_failed'),
      prIsDraft: true,
      settings: {},
      isSingleOwner: true,
      now: NOW
    })
    expect(skipped).toEqual({ kind: 'drop', reason: 'draft_pr' })

    const ready = evaluateBotPrWatchEvent({
      automation: autoWatch,
      event: ghEvent('pr_ready'),
      prIsDraft: false,
      settings: {},
      isSingleOwner: true,
      now: NOW
    })
    expect(ready.kind).toBe('drop')
    if (ready.kind === 'drop') {
      expect(ready.reason).toBe('pr_ready_armed')
      expect(ready.nextWatch?.noCiFallbackAt).toBe(NOW + 30 * 60 * 1000)
    }

    const explicitWatch = watchAutomation('explicit', {
      prWatch: createInitialPrWatch({ pr: PR, now: NOW - 10_000, explicit: true })
    })
    const explicitWake = evaluateBotPrWatchEvent({
      automation: explicitWatch,
      event: ghEvent('ci_failed'),
      prIsDraft: true,
      settings: {},
      isSingleOwner: true,
      now: NOW
    })
    expect(explicitWake.kind).toBe('wake')
  })

  it('auto-pauses on external human push (pr_pushed or unexpected headSha)', () => {
    const shaA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const shaB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    const automation = watchAutomation('w1', {
      prWatch: createInitialPrWatch({ pr: PR, now: NOW - 10_000, knownHeadSha: shaA })
    })

    const externalPush = evaluateBotPrWatchEvent({
      automation,
      event: ghEvent('pr_pushed', { actor: 'teammate', prHeadSha: shaB }),
      settings: {},
      isSingleOwner: true,
      now: NOW
    })
    expect(externalPush.kind).toBe('pause')
    if (externalPush.kind === 'pause') {
      expect(externalPush.reason).toBe('human_takeover')
    }

    const shaMismatch = evaluateBotPrWatchEvent({
      automation,
      event: ghEvent('ci_failed'),
      prHeadSha: shaB,
      settings: {},
      isSingleOwner: true,
      now: NOW
    })
    expect(shaMismatch.kind).toBe('pause')
    if (shaMismatch.kind === 'pause') {
      expect(shaMismatch.reason).toBe('human_takeover')
    }

    const sameSha = evaluateBotPrWatchEvent({
      automation,
      event: ghEvent('ci_failed'),
      prHeadSha: shaA,
      settings: {},
      isSingleOwner: true,
      now: NOW
    })
    expect(sameSha.kind).toBe('wake')
    if (sameSha.kind === 'wake') {
      expect(sameSha.nextWatch.awaitingBotPush).toBe(true)
      const afterBotFixPush = evaluateBotPrWatchEvent({
        automation: { ...automation, prWatch: sameSha.nextWatch },
        event: ghEvent('ci_passed', { prHeadSha: shaB }),
        settings: {},
        isSingleOwner: true,
        now: NOW
      })
      expect(afterBotFixPush.kind).toBe('wake')
      if (afterBotFixPush.kind === 'wake') {
        expect(afterBotFixPush.nextWatch.knownHeadSha).toBe(shaB)
        expect(afterBotFixPush.nextWatch.awaitingBotPush).toBeUndefined()
      }
    }
  })

  it('ignores review bots by default and hard-caps consecutive comment-only wakes at 10', () => {
    let automation = watchAutomation('w1')
    for (const botActor of ['coderabbitai[bot]', 'greptile-apps', 'custom-reviewer']) {
      const botDrop = evaluateBotPrWatchEvent({
        automation,
        event: ghEvent('review_comment', { actor: botActor }),
        settings: { prBotAuthorOverrides: ['custom-reviewer'] },
        isSingleOwner: true,
        now: NOW
      })
      expect(botDrop).toEqual({ kind: 'drop', reason: 'review_bot' })
    }

    const optInBot = evaluateBotPrWatchEvent({
      automation,
      event: ghEvent('review_comment', { actor: 'coderabbitai[bot]' }),
      settings: { nativeChatPrUpdates: { events: { reviewBots: true } } },
      isSingleOwner: true,
      now: NOW
    })
    expect(optInBot.kind).toBe('wake')

    for (let count = 1; count <= PR_WATCH_MAX_COMMENT_ONLY_WAKES; count++) {
      const res = evaluateBotPrWatchEvent({
        automation,
        event: ghEvent('comment', { actor: 'alice' }),
        settings: {},
        isSingleOwner: true,
        now: NOW
      })
      expect(res.kind).toBe('wake')
      if (res.kind === 'wake') {
        expect(res.nextWatch.commentOnlyWakes).toBe(count)
        automation = { ...automation, prWatch: res.nextWatch }
      }
    }

    const eleventh = evaluateBotPrWatchEvent({
      automation,
      event: ghEvent('review', { actor: 'bob' }),
      settings: {},
      isSingleOwner: true,
      now: NOW
    })
    expect(eleventh.kind).toBe('pause')
    if (eleventh.kind === 'pause') {
      expect(eleventh.reason).toBe('comment_cap')
    }
  })

  it('enforces the 3-day inactivity cutoff and terminal merge/close cleanup + global off switches', () => {
    const stale = watchAutomation('stale', {
      prWatch: createInitialPrWatch({
        pr: PR,
        now: NOW - PR_WATCH_INACTIVITY_CUTOFF_MS - 1_000,
        itemUid: 'item-1'
      })
    })
    expect(
      evaluateBotPrWatchEvent({
        automation: stale,
        event: ghEvent('pr_conflicted'),
        settings: {},
        isSingleOwner: true,
        now: NOW
      })
    ).toEqual({ kind: 'drop', reason: 'inactive_cutoff' })

    expect(
      evaluateBotPrWatchEvent({
        automation: stale,
        event: ghEvent('pr_merged'),
        settings: {},
        isSingleOwner: true,
        now: NOW
      })
    ).toEqual({ kind: 'drop', reason: 'inactive_cutoff', deleteWatch: true })

    const active = watchAutomation('active')
    const merged = evaluateBotPrWatchEvent({
      automation: active,
      event: ghEvent('pr_merged'),
      settings: {},
      isSingleOwner: true,
      now: NOW
    })
    expect(merged.kind).toBe('wake')
    if (merged.kind === 'wake') {
      expect(merged.deleteAfterRun).toBe(true)
    }

    expect(
      evaluateBotPrWatchEvent({
        automation: active,
        event: ghEvent('ci_failed'),
        settings: { nativeChatPrUpdates: { mode: 'show' } },
        isSingleOwner: true,
        now: NOW
      })
    ).toEqual({ kind: 'drop', reason: 'wake_disabled' })
  })
})
