import { describe, expect, it } from 'vitest'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { TabBarItem } from './tab-bar-item-model'
import { partitionBotHiddenTabItems, pickFallbackVisibleTab } from './bot-hidden-tabs'

const WORKSPACE_ID = folderWorkspaceKey('fw-bot')
const BOT: NonNullable<Parameters<typeof partitionBotHiddenTabItems>[0]['bot']> = {
  id: 'bot-1',
  hostId: 'local',
  chatSessionId: 'home-session',
  shares: undefined,
  hiddenChats: undefined
}

function makeChatTabItem(
  id: string,
  entityId: string,
  label: string,
  isPinned = false
): Extract<TabBarItem, { type: 'agent-session' }> {
  const tab: Tab & { contentType: 'agent-session' } = {
    id,
    entityId,
    groupId: 'g1',
    worktreeId: WORKSPACE_ID,
    executionHostId: 'local',
    contentType: 'agent-session',
    label,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0,
    isPinned
  }
  return {
    type: 'agent-session',
    id,
    unifiedTabId: id,
    isPinned,
    data: tab
  }
}

function makeTreeChat(chatId: string, overrides: Partial<BotChatTreeChat> = {}): BotChatTreeChat {
  return {
    chatId,
    title: chatId,
    origin: 'side',
    live: 'idle',
    lastActiveAt: 1_000,
    unread: false,
    closed: false,
    tab: true,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0,
    ...overrides
  }
}

describe('top tab bar hidden bot chats partitioning', () => {
  it('hides pinned bot side chat tabs without losing pin state and restores them on auto-resurface', () => {
    const home = makeChatTabItem('tab-home', 'home-session', 'Home', true)
    const pinnedIdle = makeChatTabItem('tab-commission', 'chat-commission', '提成', true)
    const pinnedBusy = makeChatTabItem('tab-release', 'chat-release', '发版', true)
    const clearedTab = makeChatTabItem('tab-sms', 'chat-sms-v2', '短信', true)
    const items = [home, pinnedIdle, pinnedBusy, clearedTab]

    const hiddenPartition = partitionBotHiddenTabItems({
      orderedItems: items,
      pinnedHomeId: home.id,
      bot: BOT,
      sharedBot: false,
      treeChats: [
        makeTreeChat('home-session', { origin: 'home' }),
        makeTreeChat('chat-commission', { title: '提成', hidden: true }),
        makeTreeChat('chat-release', { title: '发版', live: 'replying' }),
        makeTreeChat('chat-sms-root', {
          title: '短信',
          liveSessionId: 'chat-sms-v2',
          hidden: true
        })
      ],
      activeBlockedReason: 'Wait until this chat is idle to hide it'
    })

    // Hidden pinned tabs leave the visible strip while preserving isPinned: true.
    expect(hiddenPartition.visibleItems.map((i) => i.id)).toEqual(['tab-home', 'tab-release'])
    expect(hiddenPartition.hiddenItems.map((e) => [e.item.id, e.chatId, e.isPinned])).toEqual([
      ['tab-commission', 'chat-commission', true],
      ['tab-sms', 'chat-sms-root', true]
    ])

    // Home has no hide control; busy pinned side tab has hide disabled with reason.
    expect(hiddenPartition.hideControlByItemId.has('tab-home')).toBe(false)
    expect(hiddenPartition.hideControlByItemId.get('tab-release')).toEqual({
      chatId: 'chat-release',
      blockedReason: 'Wait until this chat is idle to hide it'
    })

    // Auto-resurface clears hidden -> pinned tab returns to visible strip with isPinned intact.
    const resurfacedPartition = partitionBotHiddenTabItems({
      orderedItems: items,
      pinnedHomeId: home.id,
      bot: BOT,
      sharedBot: false,
      treeChats: [
        makeTreeChat('home-session', { origin: 'home' }),
        makeTreeChat('chat-commission', { title: '提成', live: 'replying' }),
        makeTreeChat('chat-release', { title: '发版', live: 'idle' }),
        makeTreeChat('chat-sms-root', {
          title: '短信',
          liveSessionId: 'chat-sms-v2',
          hidden: true
        })
      ],
      activeBlockedReason: 'Wait until this chat is idle to hide it'
    })
    expect(resurfacedPartition.visibleItems.map((i) => [i.id, i.isPinned])).toEqual([
      ['tab-home', true],
      ['tab-commission', true],
      ['tab-release', true]
    ])
    expect(resurfacedPartition.hideControlByItemId.get('tab-release')).toEqual({
      chatId: 'chat-release',
      blockedReason: null
    })
  })

  it('falls back to Home when hiding the active tab, and never hides tabs for shared teammates', () => {
    const home = makeChatTabItem('tab-home', 'home-session', 'Home', true)
    const sideA = makeChatTabItem('tab-a', 'chat-a', 'Task A', true)
    const sideB = makeChatTabItem('tab-b', 'chat-b', 'Task B', false)

    expect(pickFallbackVisibleTab([home, sideA, sideB], home.id, sideA.id)?.id).toBe('tab-home')
    expect(pickFallbackVisibleTab([sideA, sideB], null, sideA.id)?.id).toBe('tab-b')

    const teammatePartition = partitionBotHiddenTabItems({
      orderedItems: [home, sideA],
      pinnedHomeId: home.id,
      bot: { ...BOT, hiddenChats: { 'chat-a': 1_000 } },
      sharedBot: true,
      treeChats: null,
      activeBlockedReason: 'Wait until this chat is idle to hide it'
    })
    expect(teammatePartition.visibleItems.map((i) => i.id)).toEqual(['tab-home', 'tab-a'])
    expect(teammatePartition.hiddenItems).toEqual([])
    expect(teammatePartition.hideControlByItemId.size).toBe(0)
  })
})
