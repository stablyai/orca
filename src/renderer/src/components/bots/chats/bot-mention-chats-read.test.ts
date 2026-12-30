import { expect, it, vi } from 'vitest'
import type * as BotHosts from '@/lib/bot-hosts'
import { readBotMentionChatsForDrop, requestBotMentionChats } from './bot-mention-chats-read'

const read = vi.hoisted(() => vi.fn(async () => ({ chats: [] })))

vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc: read
}))

it('distinguishes a superseded chat drop from a failed lookup', async () => {
  const bot = { hostId: 'local', id: 'mira' } as const
  const refresh = () => requestBotMentionChats(bot, 'sender')
  const drop = () => readBotMentionChatsForDrop(bot, 'sender', new AbortController().signal)

  refresh()
  const success = drop()
  refresh()
  await expect(success).resolves.toBe('superseded')

  read.mockRejectedValueOnce(new Error('offline'))
  const failure = drop()
  refresh()
  await expect(failure).resolves.toBe('superseded')

  read.mockRejectedValueOnce(new Error('offline'))
  await expect(drop()).resolves.toBeNull()
})
