// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import { useMemo } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import {
  botGroupMemberSessionIds,
  botGroupSessionIds,
  type BotGroup
} from '../../../../shared/bots/bot-group'
import type { BotItemFilter } from '../../../../shared/bots/bot-item-groups'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import type { BotItem } from '../../../../shared/bots/bot-items'
import type { BotItemsRead } from './items/use-bot-items'
import type { BotNeedView, BotNowView } from './use-bot-now'
import { useBotGroupItems, type BotGroupItems } from './use-bot-group-items'

const NOW = 1_000_000

const sharedBot: Bot = {
  id: 'bot-shared',
  name: 'Shared Bot',
  hostId: 'local',
  folder: 'shared-bot',
  folderWorkspaceId: 'ws-shared-bot',
  agent: 'antigravity',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'home-shared',
  createdAt: 1,
  updatedAt: 1
}

const groupA: BotGroup = {
  id: 'group-a',
  name: 'Group A',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: 'group-a',
  folderWorkspaceId: 'ws-group-a',
  replyMode: { kind: 'mentions' },
  members: [{ botId: sharedBot.id, sessionId: 'bot-group-member-a' }]
}

const groupB: BotGroup = {
  id: 'group-b',
  name: 'Group B',
  hostId: 'local',
  revision: 1,
  createdAt: 2,
  folder: 'group-b',
  folderWorkspaceId: 'ws-group-b',
  replyMode: { kind: 'mentions' },
  members: [{ botId: sharedBot.id, sessionId: 'bot-group-member-b' }],
  formerSessionIds: ['bot-group-member-b-former'],
  threads: [
    {
      id: 'thread-b',
      createdAt: 3,
      members: [{ botId: sharedBot.id, sessionId: 'bot-group-member-b-thread' }]
    }
  ]
}

const itemInGroupA = makeTestBotItem(10, {
  status: 'working',
  title: 'Group A active task',
  owner: { botId: sharedBot.id, name: sharedBot.name },
  chat: { kind: 'chat', id: 'bot-group-member-a', title: 'Group A' },
  links: [
    {
      kind: 'dispatch',
      ref: 'ctx-group-a',
      latest: null,
      title: 'Group A worker',
      state: 'working',
      host: null,
      startedAt: NOW - 1000,
      settledAt: null,
      report: null,
      pr: null
    }
  ]
})

const needsYouInGroupA = makeTestBotItem(11, {
  status: 'needs_you',
  title: 'Group A question',
  owner: { botId: sharedBot.id, name: sharedBot.name },
  chat: { kind: 'chat', id: 'bot-group-member-a', title: 'Group A' }
})

const itemInHome = makeTestBotItem(12, {
  status: 'working',
  title: 'Home Chat task',
  owner: { botId: sharedBot.id, name: sharedBot.name },
  chat: { kind: 'home', id: 'home-shared', title: 'Home Chat' }
})

const itemInGroupB = makeTestBotItem(20, {
  status: 'working',
  title: 'Group B active task',
  owner: { botId: sharedBot.id, name: sharedBot.name },
  chat: { kind: 'chat', id: 'bot-group-member-b', title: 'Group B' },
  links: [
    {
      kind: 'dispatch',
      ref: 'ctx-group-b',
      latest: null,
      title: 'Group B worker',
      state: 'working',
      host: null,
      startedAt: NOW - 1000,
      settledAt: null,
      report: null,
      pr: null
    }
  ]
})

const itemInGroupBFormer = makeTestBotItem(21, {
  status: 'needs_you',
  title: 'Group B former-session task',
  owner: { botId: sharedBot.id, name: sharedBot.name },
  chat: { kind: 'chat', id: 'bot-group-member-b-former', title: 'Group B' }
})

const itemInGroupBThread = makeTestBotItem(22, {
  status: 'planned',
  title: 'Group B thread task',
  owner: { botId: sharedBot.id, name: sharedBot.name },
  chat: { kind: 'chat', id: 'bot-group-member-b-thread', title: 'Group B thread' }
})

const allItems: BotItem[] = [
  itemInGroupA,
  needsYouInGroupA,
  itemInHome,
  itemInGroupB,
  itemInGroupBFormer,
  itemInGroupBThread
]

const askInGroupA: BotNeedView = {
  kind: 'side-chat',
  key: 'side-chat:bot-group-member-a',
  sessionId: 'bot-group-member-a',
  title: 'Group A'
}

const askInGroupB: BotNeedView = {
  kind: 'side-chat',
  key: 'side-chat:bot-group-member-b',
  sessionId: 'bot-group-member-b',
  title: 'Group B'
}

const askInHome: BotNeedView = {
  kind: 'chat',
  key: 'chat'
}

const mockBotRetry = vi.fn()
const mockChatRetry = vi.fn()
const mockReadMore = vi.fn(async () => null)
let chatReadFailed = false
let mockNeeds: BotNeedView[] = [askInGroupA, askInGroupB, askInHome]

const emptyActivity = { workers: [], inProgress: [], completed: [], automations: [], waits: [] }
const emptyStopped: BotNowView['stoppedForSignIn'] = []

function readOf(items: BotItem[]): BotItemsRead {
  return {
    items,
    counts: {},
    seenEventId: 'e1'
  }
}

const fullRead = readOf(allItems)
const scopedReads = new Map<string, BotItemsRead>()

function scopedReadFor(chatIds: readonly string[] | null): BotItemsRead | null {
  if (chatIds === null) {
    return null
  }
  const key = chatIds.join(',')
  let cached = scopedReads.get(key)
  if (!cached) {
    cached = readOf(allItems.filter((item) => chatIds.includes(item.chat.id)))
    scopedReads.set(key, cached)
  }
  return cached
}

vi.mock('@/lib/bot-host-views', () => ({ useBotHostOffline: () => false }))
vi.mock('./use-bot-activity', () => ({
  useBotActivity: () => emptyActivity
}))
vi.mock('./use-bot-now', () => ({
  useBotNow: (): BotNowView => ({
    needs: mockNeeds,
    stoppedForSignIn: emptyStopped,
    needsYou: mockNeeds.length,
    working: 3
  }),
  useBotNeedsYouCount: () => mockNeeds.length + 2
}))
vi.mock('./items/use-bot-items-seen-mark', () => ({ useBotItemsSeenMark: () => 'e1' }))
vi.mock('./items/use-bot-items', () => ({
  useBotItems: () => ({
    read: fullRead,
    state: 'ready',
    refreshFailed: false,
    landed: true,
    retry: mockBotRetry
  }),
  useBotChatItems: (_bot: Bot, chatIds: readonly string[] | null) => ({
    read: scopedReadFor(chatIds),
    failed: chatReadFailed,
    retry: mockChatRetry,
    readMore: mockReadMore
  }),
  readMoreBotItems: vi.fn(async () => null)
}))

const members = [sharedBot]
let latest: BotGroupItems | null = null

function Harness({
  group,
  needsYou = false
}: {
  group: BotGroup
  needsYou?: boolean
}): React.JSX.Element {
  const filter = useMemo<BotItemFilter>(
    () => ({
      chatIds: botGroupSessionIds([group, ...(group.threads ?? [])]),
      botIds: null,
      needsYou
    }),
    [group, needsYou]
  )
  const chatIdsOf = useMemo(() => (bot: Bot) => botGroupMemberSessionIds(group, bot), [group])
  const merged = useBotGroupItems(members, filter, NOW, chatIdsOf)
  latest = merged
  return <>{merged.readers}</>
}

afterEach(() => {
  cleanup()
  latest = null
  chatReadFailed = false
  mockBotRetry.mockReset()
  mockChatRetry.mockReset()
  mockReadMore.mockReset()
  mockNeeds = [askInGroupA, askInGroupB, askInHome]
})

describe('useBotGroupItems concurrent multi-group isolation', () => {
  it('shows only Group B items, asks, and counts while the same bot works concurrently in Group A', () => {
    render(<Harness group={groupB} />)
    expect(latest?.ready).toBe(true)
    expect(latest?.shown.map((item) => item.number)).toEqual([20, 21, 22])
    expect(latest?.list.groups.working.map((item) => item.number)).toEqual([20])
    expect(latest?.list.groups.needs_you.map((item) => item.number)).toEqual([21])
    expect(latest?.list.groups.planned.map((item) => item.number)).toEqual([22])
    expect(latest?.needs.map((need) => need.key)).toEqual([
      'bot-shared:side-chat:bot-group-member-b'
    ])
    expect(latest?.openCounts.get(sharedBot.id)).toBe(3)
    expect(latest?.needsYou).toBe(2)
    expect(latest?.working).toBe(1)
  })

  it('keeps Group A isolated from Group B for the same shared bot', () => {
    render(<Harness group={groupA} />)
    expect(latest?.ready).toBe(true)
    expect(latest?.shown.map((item) => item.number)).toEqual([10, 11])
    expect(latest?.list.groups.working.map((item) => item.number)).toEqual([10])
    expect(latest?.list.groups.needs_you.map((item) => item.number)).toEqual([11])
    expect(latest?.needs.map((need) => need.key)).toEqual([
      'bot-shared:side-chat:bot-group-member-a'
    ])
    expect(latest?.openCounts.get(sharedBot.id)).toBe(2)
    expect(latest?.needsYou).toBe(2)
    expect(latest?.working).toBe(1)
  })

  it('keeps Group B working count accurate when Needs you only filter is enabled', () => {
    render(<Harness group={groupB} needsYou />)
    expect(latest?.shown.map((item) => item.number)).toEqual([21])
    expect(latest?.needsYou).toBe(2)
    expect(latest?.working).toBe(1)
  })

  it('exposes the scoped chat retry handler when the group chat read fails', () => {
    chatReadFailed = true
    render(<Harness group={groupB} />)
    expect(latest?.failedRetry).toBe(mockChatRetry)
    act(() => latest?.failedRetry?.())
    expect(mockChatRetry).toHaveBeenCalledOnce()
  })
})
