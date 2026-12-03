import { describe, expect, it } from 'vitest'
import type { BotItem, BotItemEvent } from '../../shared/bots/bot-items'
import { botItemJsonView } from './bot-item-cli-status'
import { formatBotItemSearch, formatBotItemShow } from './bot-items-format'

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

  it('counts one link past the shown 50 in the singular', () => {
    const links = (count: number): BotItem['links'] =>
      Array.from({ length: count }, (_, index) => ({ kind: 'file', ref: `notes/${index}.md` }))

    expect(formatBotItemShow({ item: { ...item, links: links(51) }, events: [] }, 4_000)).toContain(
      '  1 earlier link; --json lists them all'
    )
    expect(formatBotItemShow({ item: { ...item, links: links(52) }, events: [] }, 4_000)).toContain(
      '  2 earlier links; --json lists them all'
    )
  })
})

describe('formatBotItemSearch', () => {
  const view = {
    botId: 'b1',
    botName: 'Helper',
    items: [item],
    matches: [
      {
        item: 7,
        score: 767,
        events: [{ eventId: 'e3', kind: 'commented', at: 1_000, snippet: '…跑过【审核队】列…' }]
      }
    ],
    nextCursor: 's767:7'
  }

  it('puts each matched comment under its item, indented, and prints the cursor', () => {
    const lines = formatBotItemSearch(view, 2_000_000).split('\n')
    expect(lines[0]).toMatch(/^7 {2}In progress {2}Header polish/)
    expect(lines[1]).toBe('    e3 commented · …跑过【审核队】列…')
    expect(lines[2]).toBe('More: --cursor s767:7')
  })

  it('says so when nothing matched', () => {
    expect(
      formatBotItemSearch({ botId: 'b1', botName: 'Helper', items: [], matches: [] }, 2_000_000)
    ).toBe('Helper has no items matching that.')
  })

  it('keeps the --json shape of a list: the same items, with the matches beside them', () => {
    const printed = botItemJsonView(view)
    expect(Object.keys(printed).sort()).toEqual([
      'botId',
      'botName',
      'items',
      'matches',
      'nextCursor'
    ])
    expect(printed.items).toEqual([{ ...item, status: 'in_progress' }])
    expect(printed.matches).toEqual([
      {
        item: 7,
        score: 767,
        events: [{ eventId: 'e3', kind: 'commented', at: 1_000, snippet: '…跑过【审核队】列…' }]
      }
    ])
  })
})
