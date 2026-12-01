import { expect, it } from 'vitest'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'

import { nativeChatBotAskState } from './native-chat-bot-ask-state'

const ASK = {
  questions: [{ prompt: 'CSV or JSON?', options: [{ label: 'CSV' }, { label: 'JSON' }] }]
}
const askEvent: BotItemEvent = {
  id: 'e-2',
  kind: 'commented',
  actor: { kind: 'bot', botId: 'bot-1', chatId: 'chat' },
  data: { text: 'CSV or JSON?', ask: ASK },
  at: 2
}
const item = (status: BotItem['status']): Pick<BotItem, 'status' | 'question'> => ({
  status,
  question: status === 'needs_you' ? { eventId: 'e-2', text: 'CSV or JSON?' } : null
})

it('shows the open question and its quick replies while the ask waits', () => {
  const state = nativeChatBotAskState(item('needs_you'), [askEvent], true)
  expect(state.kind).toBe('open')
  expect(state.kind === 'open' && state.askId).toBe('e-2')
  expect(state.kind === 'open' && state.decision.replies.map((reply) => reply.label)).toEqual([
    'CSV',
    'JSON'
  ])
})

it('goes quiet with the answer once the owner answered', () => {
  const answer: BotItemEvent = {
    id: 'e-3',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'CSV', answers: 'e-2' },
    at: 3
  }
  expect(nativeChatBotAskState(item('working'), [askEvent, answer], true)).toEqual({
    kind: 'settled',
    question: 'CSV or JSON?',
    answer: 'CSV'
  })
})

it('waits for the item read before deciding', () => {
  expect(nativeChatBotAskState(null, [], false)).toEqual({ kind: 'loading' })
})

it('keeps a historical ask settled while the same item waits on a newer one', () => {
  const newer = { ...askEvent, id: 'e-8' }
  expect(
    nativeChatBotAskState({ ...item('needs_you'), waitingAsk: newer.id }, [askEvent, newer], true, {
      questionEventId: askEvent.id,
      question: 'CSV or JSON?'
    })
  ).toEqual({ kind: 'settled', question: 'CSV or JSON?', answer: null })
})
