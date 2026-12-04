import { describe, expect, it, vi } from 'vitest'

vi.mock('../runtime/rpc/methods/bots-chats', () => ({ readBotChats: vi.fn() }))
vi.mock('./bot-chat-tree-host', () => ({ readSharedBotChatTree: vi.fn() }))

import { botRecentChatsSection, type BotRecentChat } from './bot-recent-chats'

const now = 1_000_000_000
const chat = (lastSaid: string | null): BotRecentChat => ({
  id: 'chat-1',
  title: 'Triage',
  lastActivityAt: now,
  lastSaid,
  workers: [],
  self: false
})

describe('botRecentChatsSection', () => {
  it.each(['NO_REPLY', 'NO_REPLYgm\n', '**NO_REPLY**', 'NO_REPLY志'])(
    'shows no last reply for a quiet answer (%j)',
    (said) => {
      const section = botRecentChatsSection('Bot', [chat(said)], now)
      expect(section?.text).not.toContain('last reply')
      expect(section?.text).not.toContain('NO_REPLY')
    }
  )

  it('shows the words of a reply without its marker', () => {
    const section = botRecentChatsSection('Bot', [chat('Merged the fix.\n\nNO_REPLYgm')], now)
    expect(section?.text).toContain('last reply: "Merged the fix."')
    expect(section?.text).not.toContain('NO_REPLY')
  })

  it('keeps a reply that only talks about the marker', () => {
    const said = 'Use NO_REPLY when nothing needs a reply.'
    const section = botRecentChatsSection('Bot', [chat(said)], now)
    expect(section?.text).toContain(`last reply: ${JSON.stringify(said)}`)
  })
})
