import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { BotChatHost } from './bot-chat-session'
import { botHomeLifecycle } from './bot-home-lifecycle'

describe('replacing a Home Chat', () => {
  it('releases the Runs carried to the new Chat when its Home cannot be saved', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replace reads only these fields.
    const bot = {
      id: 'bot-1',
      agent: 'codex',
      chatSessionId: 'old-home'
    } as Bot
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replace reads only the store.
    const host = {
      deps: { store: { getConversation: () => ({}) } }
    } as unknown as BotChatHost
    const closeChat = vi.fn(async (_sessionId: string, _successor?: string) => ({ stopped: true }))
    const releaseChatRuns = vi.fn()
    const lifecycle = botHomeLifecycle({
      bots: {
        list: () => [bot],
        setHome: async () => {
          throw new Error('disk_full')
        }
      },
      createChat: async () => {},
      closeChat,
      dropUnreadMail: async () => {},
      releaseChatRuns
    })

    await expect(lifecycle.replace(host, bot, 'owner')).rejects.toThrow('disk_full')

    // The Runs were carried to the Chat named here; it was never published, so they are let go.
    const carriedTo = closeChat.mock.calls[0]?.[1]
    expect(carriedTo).toEqual(expect.any(String))
    expect(releaseChatRuns).toHaveBeenCalledWith(carriedTo)
  })
})
