import { describe, expect, it } from 'vitest'
import { botItemSnoozeTimeFormat } from '../../../../../shared/bots/bot-item-snooze'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemLinkView } from '../../../../../shared/bots/bot-items'
import {
  botItemWaitingAutomation,
  botItemWaitingCard,
  waitingTriggerSubject
} from './bot-item-waiting-card'

const t = (_key: string, fallback: string, values?: Record<string, unknown>): string =>
  values ? fallback.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(values[k] ?? '')) : fallback

const NOW = Date.UTC(2026, 11, 8, 12, 0)
const AT_424 = Date.UTC(2026, 11, 8, 4, 24)
const formatTime = (at: number): string => (at === AT_424 ? '4:24 AM' : 'Thu 9:00 AM')

function waitingItem(
  links: BotItemLinkView[],
  note: string | null = null
): ReturnType<typeof makeTestBotItem> {
  return makeTestBotItem(748, {
    status: 'waiting',
    links,
    wait: note === null ? null : { text: note, at: NOW - 60_000 }
  })
}

describe('waitingTriggerSubject', () => {
  it.each([
    [{ source: 'github', event: 'ci_passed' }, 'CI checks'],
    [{ source: 'github', event: 'ci_failed' }, 'CI checks'],
    [{ source: 'github', event: 'ci_finished' }, 'CI checks'],
    [{ source: 'github', event: 'workflow_finished' }, 'GitHub Actions build'],
    [{ source: 'github', event: 'deploy_finished' }, 'deploy'],
    [{ source: 'github', event: 'pr_merged' }, 'PR merge'],
    [{ source: 'github', event: 'pr_closed' }, 'PR close'],
    [{ source: 'github', event: 'review' }, 'PR review'],
    [{ source: 'github', event: 'review_comment' }, 'PR review'],
    [{ source: 'github', event: 'review_requested' }, 'PR review'],
    [{ source: 'github', event: 'comment' }, 'GitHub reply'],
    [{ source: 'github', event: 'mentioned' }, 'GitHub reply'],
    [{ source: 'github', event: 'pr_pushed' }, 'PR update'],
    [{ source: 'github', event: 'issue_opened' }, 'GitHub issue'],
    [{ source: 'github', event: 'security_alert' }, 'security alert'],
    [{ source: 'github', event: 'unknown_future' }, 'GitHub event'],
    [{ source: 'slack', event: 'message' }, 'Slack reply'],
    [{ source: 'slack', event: 'mentioned' }, 'Slack reply'],
    [{ source: 'linear', event: 'issue_moved' }, 'Linear issue'],
    [{ source: 'gmail', event: 'new_email' }, 'email'],
    [{ source: 'calendar', event: 'starting_soon' }, 'calendar event'],
    [{ source: 'webhook', event: 'call' }, 'webhook'],
    [{ source: 'other', event: 'ping' }, 'event']
  ])('maps %o to %s', (trigger, expected) => {
    expect(waitingTriggerSubject(trigger, t)).toBe(expected)
  })
})

describe('botItemWaitingCard', () => {
  it('formats a timed reminder with its wake time and keeps a distinct note', () => {
    const item = waitingItem(
      [{ kind: 'automation', ref: 'a1', name: 'Usage check', active: true, wakesAt: AT_424 }],
      'Usage resets at 4:20 AM.'
    )
    expect(botItemWaitingCard(item, NOW, t, formatTime)).toEqual({
      heading: 'Waiting on reminder · 4:24 AM',
      note: 'Usage resets at 4:20 AM.'
    })
  })

  it('uses the older host’s automation name when it supplies no trigger or wake time', () => {
    const item = waitingItem(
      [{ kind: 'automation', ref: 'a1', name: 'PR acme/app#42', active: true }],
      'Checks are running.'
    )
    expect(botItemWaitingCard(item, NOW, t, formatTime)).toEqual({
      heading: 'Waiting on PR acme/app#42',
      note: 'Checks are running.'
    })
  })

  it('formats an event wait with and without a fallback deadline', () => {
    const withDeadline = waitingItem(
      [
        {
          kind: 'automation',
          ref: 'a1',
          name: 'PR o/r#48061',
          active: true,
          on: [{ source: 'github', event: 'ci_finished', subject: 'o/r#48061' }],
          wakesAt: AT_424
        }
      ],
      'Checks rerunning on PR #48061.'
    )
    expect(botItemWaitingCard(withDeadline, NOW, t, formatTime)).toEqual({
      heading: 'Waiting on CI checks · until 4:24 AM',
      note: 'Checks rerunning on PR #48061.'
    })

    const withoutDeadline = waitingItem(
      [
        {
          kind: 'automation',
          ref: 'a2',
          name: 'Run 47983019896',
          active: true,
          on: [{ source: 'github', event: 'workflow_finished' }]
        }
      ],
      'Build run 47983019896; posts the install link when it finishes.'
    )
    expect(botItemWaitingCard(withoutDeadline, NOW, t, formatTime)).toEqual({
      heading: 'Waiting on GitHub Actions build',
      note: 'Build run 47983019896; posts the install link when it finishes.'
    })
  })

  it('suppresses notes that duplicate the top line (case-insensitive, ignoring punctuation)', () => {
    const exactDup = waitingItem(
      [
        {
          kind: 'automation',
          ref: 'a1',
          name: 'ENG-212',
          active: true,
          on: [{ source: 'linear', event: 'issue_moved' }]
        }
      ],
      'Waiting on Linear issue.'
    )
    expect(botItemWaitingCard(exactDup, NOW, t, formatTime)).toEqual({
      heading: 'Waiting on Linear issue',
      note: null
    })

    const baseDupWithDeadline = waitingItem(
      [
        {
          kind: 'automation',
          ref: 'a2',
          name: 'ENG-212',
          active: true,
          on: [{ source: 'linear', event: 'issue_moved' }],
          wakesAt: AT_424
        }
      ],
      'waiting on linear issue!'
    )
    expect(botItemWaitingCard(baseDupWithDeadline, NOW, t, formatTime)).toEqual({
      heading: 'Waiting on Linear issue · until 4:24 AM',
      note: null
    })
  })

  it('returns a heading even when a linked Waiting row has no separate note', () => {
    const item = waitingItem([
      {
        kind: 'automation',
        ref: 'a1',
        name: 'Slack',
        active: true,
        on: [{ source: 'slack', event: 'message' }]
      }
    ])
    expect(botItemWaitingCard(item, NOW, t, formatTime)).toEqual({
      heading: 'Waiting on Slack reply',
      note: null
    })
  })

  it('returns null for unlinked, inactive, or non-Waiting rows', () => {
    expect(
      botItemWaitingCard(waitingItem([], 'Asked Priya by email.'), NOW, t, formatTime)
    ).toBeNull()
    expect(
      botItemWaitingCard(
        waitingItem(
          [{ kind: 'automation', ref: 'a1', name: 'Old wait', active: false, wakesAt: AT_424 }],
          'Asked Priya by email.'
        ),
        NOW,
        t,
        formatTime
      )
    ).toBeNull()
    const working = makeTestBotItem(1, {
      status: 'working',
      links: [{ kind: 'automation', ref: 'a1', name: 'Wait', active: true, wakesAt: AT_424 }]
    })
    expect(botItemWaitingCard(working, NOW, t, formatTime)).toBeNull()
  })

  it('picks the soonest active linked wait when multiple are linked', () => {
    const later = AT_424 + 3_600_000
    const item = waitingItem([
      {
        kind: 'automation',
        ref: 'no-time',
        name: 'Slack',
        active: true,
        on: [{ source: 'slack', event: 'message' }]
      },
      {
        kind: 'automation',
        ref: 'later',
        name: 'Later',
        active: true,
        wakesAt: later
      },
      {
        kind: 'automation',
        ref: 'sooner',
        name: 'Sooner',
        active: true,
        on: [{ source: 'github', event: 'pr_merged' }],
        wakesAt: AT_424
      }
    ])
    expect(botItemWaitingAutomation(item)?.ref).toBe('sooner')
    expect(botItemWaitingCard(item, NOW, t, formatTime)?.heading).toBe(
      'Waiting on PR merge · until 4:24 AM'
    )
  })

  it('reuses stable Intl.DateTimeFormatOptions identities across calls', () => {
    const dayMs = 24 * 60 * 60_000
    expect(botItemSnoozeTimeFormat(NOW + 60_000, NOW)).toBe(
      botItemSnoozeTimeFormat(NOW + 120_000, NOW)
    )
    expect(botItemSnoozeTimeFormat(NOW + 2 * dayMs, NOW)).toBe(
      botItemSnoozeTimeFormat(NOW + 3 * dayMs, NOW)
    )
    expect(botItemSnoozeTimeFormat(NOW + 10 * dayMs, NOW)).toBe(
      botItemSnoozeTimeFormat(NOW + 12 * dayMs, NOW)
    )
  })
})
