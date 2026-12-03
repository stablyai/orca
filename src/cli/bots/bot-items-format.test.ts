import { describe, expect, it } from 'vitest'
import type { BotItem, BotItemEvent } from '../../shared/bots/bot-items'
import { formatBotItemRow, formatBotItemShow, formatBotItemWrite } from './bot-items-format'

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

  it('prints priority in write, list row, show header, and priority edit events', () => {
    const urgent = { ...item, priority: 'urgent' as const }
    expect(formatBotItemWrite({ item: urgent, eventId: 'e1' })).toContain(
      'item 7 · In progress · Urgent · Header polish'
    )
    expect(formatBotItemRow(urgent, 4_000)).toContain('7  In progress  Urgent  Header polish')

    const events: BotItemEvent[] = [
      {
        id: 'e4',
        kind: 'edited',
        actor: { kind: 'owner' },
        data: { fields: { priority: { from: null, to: 'high' } } },
        at: 2_000
      },
      {
        id: 'e5',
        kind: 'edited',
        actor: { kind: 'owner' },
        data: { fields: { priority: { from: 'high', to: 'urgent' } } },
        at: 3_000
      },
      {
        id: 'e6',
        kind: 'edited',
        actor: { kind: 'owner' },
        data: { fields: { priority: { from: 'urgent', to: null } } },
        at: 3_500
      }
    ]
    const rendered = formatBotItemShow({ item: urgent, events }, 4_000)
    expect(rendered).toContain('item 7 · In progress · Urgent · Header polish')
    expect(rendered).toContain('e4  Owner: set priority to High')
    expect(rendered).toContain('e5  Owner: priority High → Urgent')
    expect(rendered).toContain('e6  Owner: cleared priority')
  })
})
