import { expect, it } from 'vitest'
import type { BotItem, BotItemEvent } from '../../../../../../src/shared/bots/items/bot-items'
import { mobileBotQuestionState } from './mobile-bot-question-state'

const event = (id: string, kind: 'bot' | 'owner', data: Record<string, unknown>): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: kind === 'bot' ? { kind, botId: 'b', chatId: 'c' } : { kind },
  data,
  at: 1
})
const ask = (id: string, prompt: string) =>
  event(id, 'bot', {
    text: prompt,
    ask: { questions: [{ prompt, options: [{ label: 'Yes' }, { label: 'No' }] }] }
  })
const item = (over: Partial<BotItem>): BotItem => ({
  uid: 'i1',
  number: 1,
  owner: { botId: 'b', name: null },
  title: 'Ship it',
  description: null,
  doneMeans: null,
  status: 'needs_you',
  chat: { id: 'c', kind: 'home', title: null },
  madeBy: null,
  question: null,
  closeNote: null,
  wait: null,
  links: [],
  version: 1,
  lastEventId: 'e9',
  othersLastEventId: 'e9',
  snoozedUntil: null,
  lastActivityAt: 1,
  createdAt: 1,
  updatedAt: 1,
  closedAt: null,
  ...over
})

it('gives an answer only to the question it named, and leaves the newer one open', () => {
  const events = [
    ask('e1', 'Ship today?'),
    event('e2', 'owner', { text: 'Yes', answers: 'e1', requestId: 'r1' }),
    ask('e3', 'Tell the team?')
  ]
  const read = { item: item({ waitingAsk: 'e3' }), events, earlier: null }
  expect(mobileBotQuestionState('e1', read)).toEqual({
    kind: 'answered',
    answers: [{ key: 'e2', requestId: 'r1', text: 'Yes', images: [] }]
  })
  expect(mobileBotQuestionState('e3', read).kind).toBe('open')
})

it('closes a question that was replaced or whose item moved on without an answer', () => {
  const replaced = {
    item: item({ waitingAsk: 'e3' }),
    events: [ask('e1', 'A?'), ask('e3', 'B?')],
    earlier: null
  }
  expect(mobileBotQuestionState('e1', replaced)).toEqual({ kind: 'closed' })
  const done = { item: item({ status: 'done' }), events: [ask('e1', 'A?')], earlier: null }
  expect(mobileBotQuestionState('e1', done)).toEqual({ kind: 'closed' })
  expect(mobileBotQuestionState('e1', 'gone')).toEqual({ kind: 'closed', gone: true })
})

it('stays open while the read is older than the question, so a new one is never hidden', () => {
  const stale = { item: item({ status: 'working', lastEventId: 'e4' }), events: [], earlier: null }
  expect(mobileBotQuestionState('e5', stale)).toEqual({ kind: 'open', decisions: null, body: '' })
  expect(mobileBotQuestionState('e5', null)).toEqual({ kind: 'open', decisions: null, body: '' })
})

it('never calls a question closed while its answer can be on an older page', () => {
  const read = { item: item({ status: 'done' }), events: [ask('e8', 'B?')], earlier: 'c1' }
  expect(mobileBotQuestionState('e1', read).kind).toBe('open')
  expect(mobileBotQuestionState('e1', { ...read, earlier: null }).kind).toBe('closed')
})
