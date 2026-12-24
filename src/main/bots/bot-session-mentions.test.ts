import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '../../shared/bot-types'
import type { BotChatRow } from '../../shared/bots/bot-chat-row'
import { BOT_HOME_CHAT_TARGET, botMentionToken } from '../../shared/bots/bot-mention-context'

vi.mock('./bot-home', () => ({
  botHomeFolder: () => '/tmp/bot-docs',
  localBotHomeFilesystem: {
    readText: async () => '# Docs\n\nMaintains docs.\n'
  }
}))

import { createBotSessionMentions } from './bot-session-mentions'

const BOT: Bot = {
  id: 'bot-docs',
  name: 'Docs',
  hostId: 'local',
  folder: 'docs',
  folderWorkspaceId: 'fw-docs',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: {},
  google: false,
  skillProjects: [],
  chatSessionId: 'home-session-1',
  createdAt: 1,
  updatedAt: 1
}

function userMentionMessage(chatId: string): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: botMentionToken(BOT, chatId) }]
  }
}

function chatRow(overrides: Partial<BotChatRow>): BotChatRow {
  return {
    id: 'home-session-1',
    title: 'Home Chat',
    lastActivityAt: 1,
    lastAsked: null,
    lastSaid: null,
    home: true,
    self: false,
    closed: false,
    ...overrides
  }
}

describe('createBotSessionMentions explicit home target', () => {
  it('emits --chat home when the bot chats list is readable and not self Home Chat', async () => {
    const mentions = createBotSessionMentions({
      botById: (id) => (id === BOT.id ? BOT : undefined),
      botChats: async () => [chatRow({})]
    })

    const ctx = await mentions('workspace-1', userMentionMessage(BOT_HOME_CHAT_TARGET))
    expect(ctx).toContain('--chat home')
    expect(ctx).toContain('"Home Chat"')
  })

  it('refuses the explicit home target when the message is written in Home Chat itself', async () => {
    const mentions = createBotSessionMentions({
      botById: (id) => (id === BOT.id ? BOT : undefined),
      botChats: async () => [chatRow({ homeOf: 'owner', self: true })]
    })

    const ctx = await mentions('home-session-1', userMentionMessage(BOT_HOME_CHAT_TARGET))
    expect(ctx).toContain('it is this chat')
    expect(ctx).not.toContain('--chat home')
  })

  it('allows the explicit home target from a teammate Home Chat since it targets the owner Home', async () => {
    const mentions = createBotSessionMentions({
      botById: (id) => (id === BOT.id ? BOT : undefined),
      botChats: async () => [
        chatRow({ id: 'teammate-home-1', homeOf: { accountId: 'acc-1' }, self: true }),
        chatRow({ id: 'home-session-1', homeOf: 'owner', self: false })
      ]
    })

    const ctx = await mentions('teammate-home-1', userMentionMessage(BOT_HOME_CHAT_TARGET))
    expect(ctx).toContain('--chat home')
  })

  it('refuses the explicit home target when the bot chats list cannot be read', async () => {
    const mentions = createBotSessionMentions({
      botById: (id) => (id === BOT.id ? BOT : undefined),
      botChats: async () => {
        throw new Error('offline')
      }
    })

    const ctx = await mentions('workspace-1', userMentionMessage(BOT_HOME_CHAT_TARGET))
    expect(ctx).toContain("Orca can't confirm it can take messages")
    expect(ctx).not.toContain('--chat home')
  })

  it('still resolves explicit non-home chat ids against the bot chats list', async () => {
    const mentions = createBotSessionMentions({
      botById: (id) => (id === BOT.id ? BOT : undefined),
      botChats: async () => [
        chatRow({}),
        chatRow({ id: 'side-1', title: 'Side Topic', home: false })
      ]
    })

    expect(await mentions('workspace-1', userMentionMessage('side-1'))).toContain('--chat side-1')
    expect(await mentions('workspace-1', userMentionMessage('missing'))).toContain(
      "it isn't one of this bot's chats"
    )
  })
})
