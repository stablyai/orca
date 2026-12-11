import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../shared/agent-session/view/structured-agent-session-projection'
import type { BotGroup } from '../../../shared/bots/bot-group'
import { publishBotGroups } from './bot-group-catalog-snapshot'
import { botGroupRoomUnread, type BotGroupRoomUnreadState } from './bot-group-room-unread'

const group: BotGroup = {
  id: 'group-1',
  name: 'Launch crew',
  hostId: 'local',
  revision: 1,
  createdAt: 1_750_000_000_000,
  folder: 'launch-crew',
  folderWorkspaceId: 'folder-workspace-1',
  replyMode: { kind: 'mentions' },
  members: [
    { botId: 'bot-a', sessionId: 'bot-group-member-main-a' },
    { botId: 'bot-b', sessionId: 'bot-group-member-main-b' }
  ],
  threads: [
    {
      id: 'thread-t',
      createdAt: 1_750_000_010_000,
      title: 'Thread T',
      members: [
        { botId: 'bot-a', sessionId: 'bot-group-member-t-a' },
        { botId: 'bot-b', sessionId: 'bot-group-member-t-b' }
      ]
    },
    {
      id: 'thread-u',
      createdAt: 1_750_000_020_000,
      title: 'Thread U',
      members: [
        { botId: 'bot-a', sessionId: 'bot-group-member-u-a' },
        { botId: 'bot-b', sessionId: 'bot-group-member-u-b' }
      ]
    }
  ]
}

const emptyState: BotGroupRoomUnreadState = {
  unreadTerminalTabs: {},
  unreadAgentCompletionPanes: {}
}

describe('botGroupRoomUnread (S-15)', () => {
  beforeEach(() => {
    publishBotGroups([group], 'local')
  })

  afterEach(() => {
    publishBotGroups([], 'local')
  })

  it('marks only thread T unread when a member session is in unreadTerminalTabs', () => {
    const state: BotGroupRoomUnreadState = {
      unreadTerminalTabs: {
        [structuredAgentSessionTabId('bot-group-member-t-a')]: 'agent-completion'
      },
      unreadAgentCompletionPanes: {}
    }

    expect(botGroupRoomUnread('thread-t', state)).toBe(true)
    expect(botGroupRoomUnread('thread-u', state)).toBe(false)
    expect(botGroupRoomUnread('group-1', state)).toBe(false)
  })

  it('marks only thread T unread when a member session is in unreadAgentCompletionPanes', () => {
    const state: BotGroupRoomUnreadState = {
      unreadTerminalTabs: {},
      unreadAgentCompletionPanes: {
        [chatPaneKey('bot-group-member-t-b')]: 'agent-completion'
      }
    }

    expect(botGroupRoomUnread('thread-t', state)).toBe(true)
    expect(botGroupRoomUnread('thread-u', state)).toBe(false)
    expect(botGroupRoomUnread('group-1', state)).toBe(false)
  })

  it('marks Main unread independently from threads and returns false when cleared', () => {
    const mainUnreadState: BotGroupRoomUnreadState = {
      unreadTerminalTabs: {},
      unreadAgentCompletionPanes: {
        [chatPaneKey('bot-group-member-main-a')]: true
      }
    }

    expect(botGroupRoomUnread('group-1', mainUnreadState)).toBe(true)
    expect(botGroupRoomUnread('thread-t', mainUnreadState)).toBe(false)
    expect(botGroupRoomUnread('thread-u', mainUnreadState)).toBe(false)

    const clearedState: BotGroupRoomUnreadState = {
      unreadTerminalTabs: {
        [structuredAgentSessionTabId('bot-group-member-t-a')]: false
      },
      unreadAgentCompletionPanes: {
        [chatPaneKey('bot-group-member-main-a')]: false
      }
    }
    expect(botGroupRoomUnread('thread-t', clearedState)).toBe(false)
    expect(botGroupRoomUnread('group-1', clearedState)).toBe(false)
    expect(botGroupRoomUnread('thread-u', emptyState)).toBe(false)
  })

  it('supports evaluating directly against a provided group object without snapshot lookup', () => {
    publishBotGroups([], 'local')
    const state: BotGroupRoomUnreadState = {
      unreadTerminalTabs: {
        [structuredAgentSessionTabId('bot-group-member-u-b')]: 'agent-completion'
      },
      unreadAgentCompletionPanes: {}
    }

    expect(botGroupRoomUnread('thread-u', state)).toBe(false)
    expect(botGroupRoomUnread('thread-u', state, group)).toBe(true)
    expect(botGroupRoomUnread('thread-t', state, group)).toBe(false)
    expect(botGroupRoomUnread('group-1', state, group)).toBe(false)
  })
})
