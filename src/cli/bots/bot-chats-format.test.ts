import { describe, expect, it } from 'vitest'
import { BOT_HOME_NAME } from '#shared/bots/chats/bot-home-of'
import type { BotChatRow } from '#shared/bots/chats/bot-chat-row'
import { formatBotChats } from './bot-chats-format'

function row(overrides: Partial<BotChatRow>): BotChatRow {
  return {
    id: 'chat-1',
    title: null,
    lastActivityAt: 1_800_000_000_000,
    lastAsked: null,
    lastSaid: null,
    home: true,
    homeOf: 'owner',
    self: true,
    closed: false,
    ...overrides
  }
}

// Guards against `orca bot chats` discarding a custom name set via `orca chat rename` on a Home Chat.
describe('formatBotChats Home Chat title', () => {
  it('shows a custom owner Home Chat title while keeping the routing hint', () => {
    const out = formatBotChats(
      { bot: 'MyBot', chats: [row({ title: 'MyBot' })] },
      undefined,
      1_800_000_000_000
    )
    expect(out).toContain('chat:chat-1  "MyBot"')
    expect(out).toContain('<- where --to bot:MyBot lands')
    expect(out).not.toContain('Home Chat')
  })

  it('keeps "Home Chat" when the owner Home Chat is unnamed or still carries the default name', () => {
    for (const title of [null, BOT_HOME_NAME]) {
      const out = formatBotChats(
        { bot: 'MyBot', chats: [row({ title })] },
        undefined,
        1_800_000_000_000
      )
      expect(out).toContain('chat:chat-1  Home Chat')
      expect(out).toContain('<- where --to bot:MyBot lands')
    }
  })
})
