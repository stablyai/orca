import { expect, it } from 'vitest'
import { botRequestSendKey } from './bot-request-chain'

const text = { subject: 'Update', body: 'Please confirm receipt.' }
const bot = { id: 'bot-1', chatSessionId: 'home-chat' }

it('gives a handoff to two chats and to the bot by name three different keys', () => {
  const a = botRequestSendKey('turn:1', bot, 'chat-a', 'handoff', text)
  const b = botRequestSendKey('turn:1', bot, 'chat-b', 'handoff', text)
  const byName = botRequestSendKey('turn:1', bot, null, 'handoff', text)
  expect(new Set([a, b, byName]).size).toBe(3)
})

it('keeps a repeated send by name the same once the first one started the Home Chat', () => {
  const beforeHome = { id: 'bot-1', chatSessionId: null }
  const first = botRequestSendKey('turn:1', beforeHome, null, 'handoff', text)
  const again = botRequestSendKey('turn:1', bot, null, 'handoff', text)
  expect(again).toBe(first)
})

it('tells two sends with the same text apart by payload, and a retry of either stays the same', () => {
  const key = (payload?: string) =>
    botRequestSendKey('turn:1', bot, null, 'handoff', { ...text, payload })
  expect(key('{"batch":2}')).not.toBe(key('{"batch":1}'))
  expect(key('{"batch":1}')).toBe(key('{"batch":1}'))
  // Stored before payloads counted, so a retry across an update still matches.
  expect(key()).toBe(
    '["turn:1","bot-1","handoff","95f1d31bf112874031d21b7d2cf2300ef49585412a21d34ef520feea09936de8",null]'
  )
})

it('tells two sends with the same text apart by their item', () => {
  const key = (itemUid?: string) => botRequestSendKey('turn:1', bot, null, 'handoff', text, itemUid)
  expect(new Set([key(), key('item-1'), key('item-2')]).size).toBe(3)
  expect(key('item-1')).toBe(key('item-1'))
})
