import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { botRequestAttachmentIdentity, botRequestSendKey } from './bot-request-chain'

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

it('keys two different images of one subject as two sends and a re-sent image as one', () => {
  const first = botRequestSendKey('turn:1', bot, null, 'handoff', text, ['digest-a'])
  const different = botRequestSendKey('turn:1', bot, null, 'handoff', text, ['digest-b'])
  const again = botRequestSendKey('turn:1', bot, null, 'handoff', text, ['digest-a'])
  expect(different).not.toBe(first)
  expect(again).toBe(first)
})

it("keeps a file-less send's key exactly as it was before images joined the key", () => {
  const plain = botRequestSendKey('turn:1', bot, 'chat-a', 'handoff', text)
  const named = botRequestSendKey('turn:1', bot, 'chat-a', 'handoff', text, [])
  expect(named).toBe(plain)
  expect(plain).toBe(
    '["turn:1","bot-1","handoff","95f1d31bf112874031d21b7d2cf2300ef49585412a21d34ef520feea09936de8","chat-a"]'
  )
})

it('identifies an image by its bytes, not by the store path a copy minted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-send-key-'))
  const shot = join(dir, 'shot.png')
  await writeFile(shot, Buffer.from('pixels-one'))
  const copy = join(dir, 'copy.png')
  await writeFile(copy, Buffer.from('pixels-one'))
  const other = join(dir, 'other.png')
  await writeFile(other, Buffer.from('pixels-two'))
  const identity = await botRequestAttachmentIdentity([shot])
  expect(identity).toEqual(await botRequestAttachmentIdentity([copy]))
  expect(await botRequestAttachmentIdentity([other])).not.toEqual(identity)
})

it("keeps an unreadable image's path as its identity instead of failing the send", async () => {
  const missing = join(await mkdtemp(join(tmpdir(), 'orca-send-key-')), 'gone.png')
  expect(await botRequestAttachmentIdentity([missing])).toEqual([missing])
})
