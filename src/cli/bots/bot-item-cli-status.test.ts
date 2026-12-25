import { describe, expect, it } from 'vitest'
import type { BotItem } from '../../shared/bots/bot-items'
import { botItemJsonView } from './bot-item-cli-status'

const item: BotItem = {
  uid: 'item-a',
  number: 3,
  owner: { botId: 'bot-a', name: 'Frontend' },
  title: 'Ship the board',
  description: null,
  doneMeans: null,
  status: 'working',
  chat: { id: 'chat-a', kind: 'home', title: null },
  madeBy: null,
  question: null,
  closeNote: null,
  wait: null,
  links: [
    {
      kind: 'item',
      ref: 'item-b',
      item: {
        number: 4,
        owner: { botId: 'bot-b', name: 'Backend' },
        title: 'API',
        status: 'working'
      }
    },
    { kind: 'item', ref: 'item-c', item: null }
  ],
  version: 1,
  lastEventId: 'e1',
  othersLastEventId: 'e1',
  snoozedUntil: null,
  lastActivityAt: 1,
  createdAt: 1,
  updatedAt: 1,
  closedAt: null
}

// Items Board reads this JSON: a linked item's status must use the same word as the item's own.
describe('botItemJsonView', () => {
  it('names in progress the same way for a shown item and its linked items', () => {
    expect(botItemJsonView({ item })).toMatchObject({
      item: {
        status: 'in_progress',
        links: [{ item: { status: 'in_progress' } }, { item: null }]
      }
    })
  })

  it('names in progress the same way for listed items and their linked items', () => {
    expect(botItemJsonView({ items: [item] })).toMatchObject({
      items: [
        { status: 'in_progress', links: [{ item: { status: 'in_progress' } }, { item: null }] }
      ]
    })
  })
})
