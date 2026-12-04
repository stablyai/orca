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
  return { source: 'github' as const, event, occurredAt: NOW, ...extra }
}

describe('bot-pr-watch-policy', () => {
  it('routes strictly to one owner: explicit watch-pr (including once waits) beats auto-armed, newest wins tie-break', () => {
    const olderAuto = watchAutomation('auto-old', {
      prWatch: createInitialPrWatch({ pr: PR, now: NOW - 60_000, itemUid: 'item-a' })
    })
    const newerAuto = watchAutomation('auto-new', {
      prWatch: createInitialPrWatch({ pr: PR, now: NOW - 5_000, itemUid: 'item-b' })
    })
    expect(resolveBotPrWatchOwner([olderAuto, newerAuto], PR)).toBe('auto-new')

    const explicitOnceWait: BotPrWatchCandidate = {
      id: 'once-wait',
      enabled: true,
      once: { by: NOW + 60_000 },
      bot: { botId: 'bot-once', runsIn: 'chat', resultsTo: 'chat' },
      on: [{ id: 't1', source: 'github', event: 'ci_finished', subject: PR }],
      dtstart: EVENT_ONLY_SCHEDULE.dtstart,
      createdAt: NOW - 120_000,
      updatedAt: NOW - 120_000
    }
    expect(resolveBotPrWatchOwner([olderAuto, newerAuto, explicitOnceWait], PR)).toBe('once-wait')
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
    }
  })

  it('skips Draft PRs on auto-armed watches, wakes explicit watches, and drops pr_ready without burning a turn', () => {
    const autoWatch = watchAutomation('auto')
    expect(
      evaluateBotPrWatchEvent({
        automation: autoWatch,
        event: ghEvent('ci_failed'),
        prIsDraft: true,
        settings: {},
        isSingleOwner: true,
        now: NOW
      })
    ).toMatchObject({ kind: 'drop', reason: 'draft_pr' })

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
    }

    const explicitWatch = watchAutomation('explicit', {
      prWatch: createInitialPrWatch({ pr: PR, now: NOW - 10_000, explicit: true })
    })
    expect(
      evaluateBotPrWatchEvent({
        automation: explicitWatch,
        event: ghEvent('ci_failed'),
        prIsDraft: true,
        settings: {},
        isSingleOwner: true,
        now: NOW
      }).kind
    ).toBe('wake')
  })

  it('pauses on unexpected external push while accepting expected bot fix pushes (via pr_pushed or headSha)', () => {
    const shaA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const shaB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    const shaC = 'cccccccccccccccccccccccccccccccccccccccc'
    const automation = watchAutomation('w1', {
      prWatch: createInitialPrWatch({ pr: PR, now: NOW - 10_000, knownHeadSha: shaA })
    })

    expect(
      evaluateBotPrWatchEvent({
        automation,
        event: ghEvent('pr_pushed', { actor: 'teammate', prHeadSha: shaB }),
        settings: {},
        isSingleOwner: true,
        now: NOW
      }).kind
    ).toBe('pause')

    expect(
      evaluateBotPrWatchEvent({
        automation,
        event: ghEvent('ci_failed'),
        prHeadSha: shaB,
        settings: {},
        isSingleOwner: true,
        now: NOW
      }).kind
    ).toBe('pause')

    const fixWake = evaluateBotPrWatchEvent({
      automation,
      event: ghEvent('ci_failed'),
      prHeadSha: shaA,
      settings: {},
      isSingleOwner: true,
      now: NOW
    })
    expect(fixWake.kind).toBe('wake')
    if (fixWake.kind === 'wake') {
      expect(fixWake.nextWatch.awaitingBotPush).toBe(true)
      // Expected bot fix push arriving via pr_pushed updates knownHeadSha without false takeover.
      const botPush = evaluateBotPrWatchEvent({
        automation: { ...automation, prWatch: fixWake.nextWatch },
        event: ghEvent('pr_pushed', { prHeadSha: shaB }),
        settings: {},
        isSingleOwner: true,
        now: NOW
      })
      expect(botPush.kind).toBe('drop')
      if (botPush.kind === 'drop') {
        expect(botPush.reason).toBe('bot_push_recorded')
        expect(botPush.nextWatch?.knownHeadSha).toBe(shaB)
        expect(botPush.nextWatch?.awaitingBotPush).toBeUndefined()
        // Delayed pr_pushed for the already-recorded SHA drops cleanly without false takeover.
        expect(
          evaluateBotPrWatchEvent({
            automation: { ...automation, prWatch: botPush.nextWatch! },
            event: ghEvent('pr_pushed', { prHeadSha: shaB }),
            settings: {},
            isSingleOwner: true,
            now: NOW
          })
        ).toEqual({ kind: 'drop', reason: 'push_already_recorded' })
        // Any subsequent push for a new SHA once awaitingBotPush cleared pauses as human takeover.
        const laterHuman = evaluateBotPrWatchEvent({
          automation: { ...automation, prWatch: botPush.nextWatch! },
          event: ghEvent('pr_pushed', { prHeadSha: shaC }),
          settings: {},
          isSingleOwner: true,
          now: NOW
        })
        expect(laterHuman.kind).toBe('pause')
      }
    }
  })

  it('ignores review bots by default and hard-caps consecutive comment-only wakes at 10', () => {
    let automation = watchAutomation('w1')
    for (const botActor of ['coderabbitai[bot]', 'greptile-apps', 'custom-reviewer']) {
      expect(
        evaluateBotPrWatchEvent({
          automation,
          event: ghEvent('review_comment', { actor: botActor }),
          settings: { prBotAuthorOverrides: ['custom-reviewer'] },
          isSingleOwner: true,
          now: NOW
        })
      ).toEqual({ kind: 'drop', reason: 'review_bot' })
    }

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

  it('enforces the 3-day inactivity cutoff on conflict/merge/close and terminal merge/close cleanup', () => {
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
  })
})
