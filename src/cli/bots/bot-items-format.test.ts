import { describe, expect, it } from 'vitest'
import type { BotItem, BotItemEvent } from '../../shared/bots/bot-items'
import { formatBotItemList, formatBotItemShow } from './bot-items-format'

const item: BotItem = {
  uid: 'i-1',
  number: 7,
  owner: { botId: 'b1', name: 'Helper' },
  title: 'Header polish',
  description: null,
  doneMeans: null,
  status: 'working',
  chat: { id: 'c1', kind: 'home', title: null },
  madeBy: null,
  question: null,
  closeNote: null,
  wait: null,
  links: [],
  version: 2,
  lastEventId: 'e3',
  othersLastEventId: 'e3',
  snoozedUntil: null,
  lastActivityAt: 1_000,
  createdAt: 1_000,
  updatedAt: 1_000,
  closedAt: null
}

describe('formatBotItemShow', () => {
  it('skips unreadable wait_ended events while printing readable ones', () => {
    const events: BotItemEvent[] = [
      {
        id: 'e1',
        kind: 'made',
        actor: { kind: 'bot', botId: 'b1', chatId: 'c1' },
        data: { title: 'Header polish' },
        at: 1_000
      },
      {
        id: 'e2',
        kind: 'wait_ended',
        actor: { kind: 'orca', why: 'wait' },
        data: { id: 'a1', name: 'Future wait', ending: { kind: 'future_kind', at: 2_000 } },
        at: 2_000
      },
      {
        id: 'e3',
        kind: 'wait_ended',
        actor: { kind: 'orca', why: 'wait' },
        data: {
          id: 'a2',
          name: 'PR stablyai/orca#48061',
          on: [{ source: 'github', event: 'ci_finished', subject: 'stablyai/orca#48061' }],
          ending: {
            kind: 'event',
            at: 3_000,
            event: { source: 'github', event: 'ci_finished' }
          },
          chatId: 'item-chat'
        },
        at: 3_000
      }
    ]

    const rendered = formatBotItemShow({ item, events }, 4_000)

    expect(rendered).not.toContain('e2')
    expect(rendered).not.toContain('a wait ended')
    expect(rendered).toContain('e1  made "Header polish"')
    expect(rendered).toContain('e3  Orca: Wait on PR #48061 woke when CI finished · chat item-chat')
  })
})

describe('formatBotItemList catch-up', () => {
  it('labels the default 24h window and an explicit --since window', () => {
    const defaultWindow = formatBotItemList(
      {
        botId: 'b1',
        botName: 'Helper',
        items: [item],
        counts: { working: 1 },
        catchUp: { cutoffAt: 5_000 }
      },
      10_000
    )
    expect(defaultWindow).toContain('Catch-up window: last 24h (since ')

    const explicitWindow = formatBotItemList(
      {
        botId: 'b1',
        botName: 'Helper',
        items: [item],
        counts: { working: 1 },
        catchUp: { cutoffAt: 5_000, explicit: true }
      },
      10_000
    )
    expect(explicitWindow).toContain('Catch-up window: since ')
    expect(explicitWindow).not.toContain('last 24h')
  })

  it('keeps an open decision older than the cutoff and marks a finished item changed after it', () => {
    const cutoffAt = 5_000
    const oldDecision: BotItem = {
      ...item,
      uid: 'i-old-ask',
      number: 42,
      title: 'Export format',
      status: 'needs_you',
      question: {
        eventId: 'e1',
        text: 'Choose CSV (recommended) or JSON.',
        decisions: [
          {
            question: 'Which export format?',
            replies: [
              { label: 'CSV', recommended: true },
              { label: 'JSON', recommended: false }
            ]
          }
        ]
      },
      lastActivityAt: 2_000,
      updatedAt: 2_000
    }
    const doneAfterCutoff: BotItem = {
      ...item,
      uid: 'i-done-after',
      number: 53,
      title: 'Restore export totals',
      status: 'done',
      lastActivityAt: 8_000,
      updatedAt: 8_000,
      closedAt: 8_000
    }

    const rendered = formatBotItemList(
      {
        botId: 'b1',
        botName: 'Helper',
        items: [doneAfterCutoff, oldDecision],
        counts: { done: 1, needs_you: 1 },
        catchUp: { cutoffAt, explicit: true }
      },
      10_000
    )

    expect(rendered).toContain('Catch-up window: since ')
    expect(rendered).toContain('42  Needs you  Export format')
    expect(rendered).not.toContain(
      '42  Needs you  Export format  Home Chat  0m  (changed after cutoff)'
    )
    expect(rendered).toContain(
      '53  Done  Restore export totals  Home Chat  0m  (changed after cutoff)'
    )
  })

  it('prints uncached manual PR links in text rows so PR discovery does not drop them', () => {
    const manualPrItem: BotItem = {
      ...item,
      uid: 'i-pr',
      number: 37,
      title: 'Search fix',
      status: 'waiting',
      links: [{ kind: 'pr', ref: 'example/repo#42', pr: null }]
    }
    const rendered = formatBotItemList(
      {
        botId: 'b1',
        botName: 'Helper',
        items: [manualPrItem],
        counts: {}
      },
      10_000
    )
    expect(rendered).toContain('37  Waiting  Search fix · pr:example/repo#42')
  })
})
