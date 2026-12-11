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

it('keeps the same key for a repeated handoff to the same chat', () => {
  const first = botRequestSendKey('turn:1', bot, 'chat-a', 'handoff', text)
  const again = botRequestSendKey('turn:1', bot, 'chat-a', 'handoff', text)
  expect(again).toBe(first)
})

it('keys a send by the bot name the same as one naming its Home Chat id', () => {
  const byName = botRequestSendKey('turn:1', bot, null, 'handoff', text)
  const byHomeId = botRequestSendKey('turn:1', bot, 'home-chat', 'handoff', text)
  expect(byHomeId).toBe(byName)
})

it('keeps a repeated send by name the same once the first one started the Home Chat', () => {
  const beforeHome = { id: 'bot-1', chatSessionId: null }
  const first = botRequestSendKey('turn:1', beforeHome, null, 'handoff', text)
  const again = botRequestSendKey('turn:1', bot, null, 'handoff', text)
  expect(again).toBe(first)
})
