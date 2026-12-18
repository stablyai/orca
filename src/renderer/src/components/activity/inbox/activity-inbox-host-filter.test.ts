import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { HostAccessRequest } from '@/lib/bot-access-requests'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import type { AgentEntry } from './activity-inbox-agent-entries'

const mockState = vi.hoisted(
  (): {
    bots: Bot[]
    countsByBot: Map<string, number>
    othersLastByBot: Map<string, number | null>
    hostStateByHost: Map<string, string>
    sharedHostIds: Set<string>
    requests: HostAccessRequest[]
  } => ({
    bots: [],
    countsByBot: new Map(),
    othersLastByBot: new Map(),
    hostStateByHost: new Map(),
    sharedHostIds: new Set(),
    requests: []
  })
)

vi.mock('@/lib/bot-catalog-snapshot', () => ({
  readBots: () => mockState.bots,
  readBotHostState: (hostId: string) => mockState.hostStateByHost.get(hostId) ?? 'live',
  readBotItemsNeedingOwner: (bot: Bot) =>
    mockState.countsByBot.get(`${bot.hostId}\u0000${bot.id}`) ?? 0,
  readBotNeedsYouOthersLast: (bot: Bot) =>
    mockState.othersLastByBot.get(`${bot.hostId}\u0000${bot.id}`) ?? 10,
  subscribeToBotChanges: () => () => {}
}))

vi.mock('@/lib/bot-access-requests', () => ({
  readRequests: () => mockState.requests,
  useAccessRequests: () => mockState.requests
}))

vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', () => ({
  isSharedBotHost: (hostId: ExecutionHostId) => mockState.sharedHostIds.has(hostId),
  useSharedBotHosts: () => []
}))

const {
  hasActivityInboxAgentAttention,
  hasActivityInboxBotAttention,
  isLiveAccessRequest,
  readActivityInboxBotKeys,
  readActivityInboxBots
} = await import('./activity-inbox')
const {
  buildActivityInboxEntries,
  filterActivityInboxAgentEntriesByHost,
  filterHiddenUnreadBotThreadsByHost,
  isActivityInboxEntryHostVisible,
  isActivityInboxWorktreeIdHostVisible,
  resolveActivityInboxHostScope
} = await import('./activity-inbox-host-filter')

const HOST_A: ExecutionHostId = 'runtime:host-a'
const HOST_B: ExecutionHostId = 'runtime:host-b'
const HOST_SHARED: ExecutionHostId = 'runtime:shared-host'
const NOW = 1_700_000_000_000

function makeBot(id: string, hostId: ExecutionHostId, folderWorkspaceId = `fw-${id}`): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests read only these Bot fields.
  return {
    id,
    hostId,
    name: `Bot ${id}`,
    folderWorkspaceId,
    paused: false,
    itemsSeen: 1
  } as unknown as Bot
}

function makeThread(overrides: {
  paneKey: string
  worktreeId: string
  hostId?: ExecutionHostId
  repoHostId?: ExecutionHostId
}): AgentPaneThread {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial fixture for host filter checks.
  return {
    paneKey: overrides.paneKey,
    paneTitle: 'Task',
    worktree: {
      id: overrides.worktreeId,
      repoId: 'repo-1',
      ...(overrides.hostId ? { hostId: overrides.hostId } : {})
    },
    repo: overrides.repoHostId
      ? { id: 'repo-1', executionHostId: overrides.repoHostId, connectionId: null }
      : null,
    unread: true,
    latestTimestamp: NOW
  } as unknown as AgentPaneThread
}

function makeAgentEntry(overrides: {
  paneKey: string
  worktreeId: string
  hostId?: ExecutionHostId
  repoHostId?: ExecutionHostId
  bot?: Bot | null
}): AgentEntry {
  return {
    kind: 'agent',
    key: `agent:${overrides.paneKey}`,
    at: NOW,
    thread: makeThread(overrides),
    ask: false,
    read: false,
    bot: overrides.bot ?? null
  }
}

function makeItemEntry(bot: Bot, uid: string): ActivityInboxEntry {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial fixture for host filter checks.
  const item = { uid, number: 1, title: `Item ${uid}`, lastActivityAt: NOW } as BotItem
  return {
    kind: 'item',
    key: `item:${bot.hostId}\u0000${bot.id}:${uid}`,
    at: NOW,
    bot,
    read: false,
    item
  }
}

function makeAccessRequest(bot: Bot, requestId: string): HostAccessRequest {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial fixture for host filter checks.
  return {
    hostId: bot.hostId,
    botId: bot.id,
    requestId,
    source: 'slack',
    createdAt: NOW - 1000,
    expiresAt: NOW + 60_000,
    requester: { name: 'Requester', handle: 'requester' }
  } as unknown as HostAccessRequest
}

beforeEach(() => {
  mockState.bots = []
  mockState.countsByBot.clear()
  mockState.othersLastByBot.clear()
  mockState.hostStateByHost.clear()
  mockState.sharedHostIds.clear()
  mockState.requests = []
})

describe('activity-inbox host filtering', () => {
  it('leaves all bots, items, agents, and access requests visible when no host filter is active', () => {
    const botLocal = makeBot('local', 'local')
    const botA = makeBot('a', HOST_A)
    const botB = makeBot('b', HOST_B)
    mockState.bots = [botLocal, botA, botB]
    mockState.countsByBot.set(`local\u0000local`, 1)
    mockState.countsByBot.set(`${HOST_A}\u0000a`, 1)
    mockState.countsByBot.set(`${HOST_B}\u0000b`, 4)

    expect(readActivityInboxBots(true, null).map(({ bot }) => bot.id)).toEqual(['local', 'a', 'b'])
    expect(hasActivityInboxBotAttention(true, null)).toBe(true)

    const scope = resolveActivityInboxHostScope({
      botsVisibleHostIds: null,
      visibleWorkspaceHostIds: null,
      workspaceHostScope: 'all'
    })
    const agentEntries = [
      makeAgentEntry({ paneKey: 'p-local', worktreeId: 'wt-local' }),
      makeAgentEntry({ paneKey: 'p-a', worktreeId: 'wt-a', hostId: HOST_A }),
      makeAgentEntry({ paneKey: 'p-b', worktreeId: 'wt-b', hostId: HOST_B }),
      makeAgentEntry({ paneKey: 'p-bot-b', worktreeId: folderWorkspaceKey('fw-b'), bot: botB })
    ]
    expect(filterActivityInboxAgentEntriesByHost(agentEntries, scope)).toBe(agentEntries)
    expect(isActivityInboxEntryHostVisible(makeItemEntry(botB, 'i1'), scope)).toBe(true)
    expect(isLiveAccessRequest(makeAccessRequest(botB, 'req-b'), NOW, null)).toBe(true)
  })

  it('excludes hidden paired machines from bot sources, bot attention, access requests, and bot-owned agents', () => {
    const botLocal = makeBot('local', 'local')
    const botA = makeBot('a', HOST_A)
    const botB = makeBot('b', HOST_B)
    const botShared = makeBot('shared', HOST_SHARED)
    mockState.bots = [botLocal, botA, botB, botShared]
    mockState.sharedHostIds.add(HOST_SHARED)
    mockState.countsByBot.set(`local\u0000local`, 1)
    mockState.countsByBot.set(`${HOST_A}\u0000a`, 1)
    mockState.countsByBot.set(`${HOST_B}\u0000b`, 4)
    mockState.countsByBot.set(`${HOST_SHARED}\u0000shared`, 2)

    const visibleBots: ExecutionHostId[] = ['local', HOST_A]
    expect(readActivityInboxBots(true, visibleBots).map(({ bot }) => bot.id)).toEqual([
      'local',
      'a',
      'shared'
    ])
    expect(readActivityInboxBotKeys(true, visibleBots)).toBe(
      `local\u0000local\u0001${HOST_A}\u0000a\u0001${HOST_SHARED}\u0000shared`
    )

    // Bot attention stays dark when only the hidden machine has new Needs-you items.
    mockState.countsByBot.set(`local\u0000local`, 0)
    mockState.countsByBot.set(`${HOST_A}\u0000a`, 0)
    mockState.countsByBot.set(`${HOST_SHARED}\u0000shared`, 0)
    expect(hasActivityInboxBotAttention(true, visibleBots)).toBe(false)
    expect(hasActivityInboxBotAttention(true, null)).toBe(true)

    // Access requests follow the same Bots -> Hosts filter and keep shared hosts visible.
    expect(isLiveAccessRequest(makeAccessRequest(botA, 'r-a'), NOW, visibleBots)).toBe(true)
    expect(isLiveAccessRequest(makeAccessRequest(botB, 'r-b'), NOW, visibleBots)).toBe(false)
    expect(isLiveAccessRequest(makeAccessRequest(botShared, 'r-s'), NOW, visibleBots)).toBe(true)

    // Bot-owned agent rows and hidden unread bot turns respect botsVisibleHostIds.
    const scope = resolveActivityInboxHostScope({
      botsVisibleHostIds: visibleBots,
      visibleWorkspaceHostIds: null,
      workspaceHostScope: 'all'
    })
    const botAAgent = makeAgentEntry({
      paneKey: 'bot-a-pane',
      worktreeId: folderWorkspaceKey('fw-a'),
      hostId: HOST_A,
      bot: botA
    })
    const botBAgent = makeAgentEntry({
      paneKey: 'bot-b-pane',
      worktreeId: folderWorkspaceKey('fw-b'),
      hostId: HOST_B,
      bot: botB
    })
    const sharedBotAgent = makeAgentEntry({
      paneKey: 'bot-shared-pane',
      worktreeId: folderWorkspaceKey('fw-shared'),
      hostId: HOST_SHARED,
      bot: botShared
    })
    expect(
      filterActivityInboxAgentEntriesByHost([botAAgent, botBAgent, sharedBotAgent], scope).map(
        (entry) => entry.key
      )
    ).toEqual(['agent:bot-a-pane', 'agent:bot-shared-pane'])

    const hiddenThreads = [
      makeThread({ paneKey: 'h-a', worktreeId: folderWorkspaceKey('fw-a'), hostId: HOST_A }),
      makeThread({ paneKey: 'h-b', worktreeId: folderWorkspaceKey('fw-b'), hostId: HOST_B }),
      makeThread({ paneKey: 'h-b-fallback', worktreeId: folderWorkspaceKey('fw-b') })
    ]
    expect(
      filterHiddenUnreadBotThreadsByHost(hiddenThreads, mockState.bots, scope).map(
        (thread) => thread.paneKey
      )
    ).toEqual(['h-a'])
  })

  it('filters non-bot workspace agents by visibleWorkspaceHostIds and legacy workspaceHostScope with local fallback', () => {
    const localMissingHost = makeAgentEntry({ paneKey: 'local-default', worktreeId: 'wt-local' })
    const hostAFromRepo = makeAgentEntry({
      paneKey: 'repo-a',
      worktreeId: 'wt-a',
      repoHostId: HOST_A
    })
    const hostBExplicit = makeAgentEntry({
      paneKey: 'wt-b',
      worktreeId: 'wt-b',
      hostId: HOST_B
    })

    const multiHostScope = resolveActivityInboxHostScope({
      botsVisibleHostIds: null,
      visibleWorkspaceHostIds: ['local', HOST_A],
      workspaceHostScope: 'all'
    })
    expect(
      filterActivityInboxAgentEntriesByHost(
        [localMissingHost, hostAFromRepo, hostBExplicit],
        multiHostScope
      ).map((entry) => entry.key)
    ).toEqual(['agent:local-default', 'agent:repo-a'])

    const remoteOnlyScope = resolveActivityInboxHostScope({
      botsVisibleHostIds: null,
      visibleWorkspaceHostIds: [HOST_B],
      workspaceHostScope: 'all'
    })
    expect(
      filterActivityInboxAgentEntriesByHost(
        [localMissingHost, hostAFromRepo, hostBExplicit],
        remoteOnlyScope
      ).map((entry) => entry.key)
    ).toEqual(['agent:wt-b'])

    const legacyLocalScope = resolveActivityInboxHostScope({
      botsVisibleHostIds: null,
      visibleWorkspaceHostIds: null,
      workspaceHostScope: 'local'
    })
    expect(
      filterActivityInboxAgentEntriesByHost(
        [localMissingHost, hostAFromRepo, hostBExplicit],
        legacyLocalScope
      ).map((entry) => entry.key)
    ).toEqual(['agent:local-default'])
  })

  it('drops a previously opened entry immediately when its host is excluded', () => {
    const botB = makeBot('b', HOST_B)
    const openedItem = makeItemEntry(botB, 'item-b-1')
    const scope = resolveActivityInboxHostScope({
      botsVisibleHostIds: ['local', HOST_A],
      visibleWorkspaceHostIds: null,
      workspaceHostScope: 'all'
    })

    const entries = buildActivityInboxEntries({
      agentEntries: [],
      itemsByBot: new Map(),
      countedBotsByKey: new Map(),
      itemMarks: {},
      requests: [],
      bots: [botB],
      opened: openedItem,
      openedKey: openedItem.key,
      allThreads: [],
      hostScope: scope
    })
    expect(entries).toEqual([])
  })

  it('keeps rail dot agent attention aligned with workspace and bot host filters', () => {
    const botB = makeBot('b', HOST_B)
    const statusEntry = (paneKey: string): AgentStatusEntry => ({
      state: 'waiting',
      prompt: 'Need input',
      updatedAt: NOW,
      stateStartedAt: NOW - 1000,
      agentType: 'claude',
      paneKey,
      terminalTitle: 'claude',
      stateHistory: []
    })

    const worktrees = new Map<string, { id: string; repoId: string; hostId?: ExecutionHostId }>([
      ['wt-local', { id: 'wt-local', repoId: 'repo-local' }],
      ['wt-b', { id: 'wt-b', repoId: 'repo-b', hostId: HOST_B }],
      [
        folderWorkspaceKey('fw-b'),
        { id: folderWorkspaceKey('fw-b'), repoId: '__folder__', hostId: HOST_B }
      ]
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests read only these store fields.
    const appState = {
      repos: [
        { id: 'repo-local', executionHostId: null, connectionId: null },
        { id: 'repo-b', executionHostId: HOST_B, connectionId: null }
      ],
      folderWorkspaces: [],
      worktreesByRepo: {},
      detectedWorktreesByRepo: {},
      workspaceLineageByWorktreeId: {},
      getKnownWorktreeById: (id: string) => worktrees.get(id)
    } as unknown as AppState

    const makeSource = (entries: Record<string, string>) => {
      const map = new Map(
        Object.entries(entries).map(([paneKey]) => [paneKey, statusEntry(paneKey)])
      )
      const statuses = Object.assign(map, {
        projection: { rowWorktree: (paneKey: string) => entries[paneKey] ?? null }
      })
      return {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: scan reads entries(), get(), and projection.rowWorktree.
        agentStatusByPaneKey: statuses as unknown as AppState['agentStatusByPaneKey'],
        migrationUnsupportedByPtyId: {},
        acknowledgedAgentsByPaneKey: {},
        activityClearedAtByPaneKey: {}
      }
    }

    const hostScope = resolveActivityInboxHostScope({
      botsVisibleHostIds: ['local', HOST_A],
      visibleWorkspaceHostIds: ['local', HOST_A],
      workspaceHostScope: 'all'
    })
    const isVisible = (worktreeId: string) =>
      isActivityInboxWorktreeIdHostVisible(appState, [botB], worktreeId, hostScope)

    // Only excluded-host workspace & bot panes waiting -> dot stays dark.
    expect(
      hasActivityInboxAgentAttention(
        makeSource({ 'pane-b': 'wt-b', 'pane-bot-b': folderWorkspaceKey('fw-b') }),
        NOW,
        null,
        isVisible
      )
    ).toBe(false)

    // A visible local pane (even with missing explicit hostId) lights the dot.
    expect(
      hasActivityInboxAgentAttention(
        makeSource({ 'pane-b': 'wt-b', 'pane-local': 'wt-local' }),
        NOW,
        null,
        isVisible
      )
    ).toBe(true)
  })
})
