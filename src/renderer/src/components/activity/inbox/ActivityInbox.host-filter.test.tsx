// @vitest-environment happy-dom

import React, { useState } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { BotItemsListRead } from '../../../../../shared/bots/bot-item-schema'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type * as AgentPaneThreadsModule from '../threads/use-agent-pane-threads'

const HOST_A: ExecutionHostId = 'runtime:host-a'
const HOST_B: ExecutionHostId = 'runtime:host-b'
const LIVE_HOST_IDS: readonly ExecutionHostId[] = ['local', HOST_A, HOST_B]

const fixtures = vi.hoisted(
  (): {
    bots: Bot[]
    itemsByBotId: Map<string, BotItem[]>
    countsByBotKey: Map<string, number>
    threads: AgentPaneThread[]
    rpcBotIds: string[]
    acknowledged: string[]
  } => ({
    bots: [],
    itemsByBotId: new Map(),
    countsByBotKey: new Map(),
    threads: [],
    rpcBotIds: [],
    acknowledged: []
  })
)

vi.mock('@/lib/bots-enabled', () => ({
  selectBotsEnabled: () => true
}))

vi.mock('@/lib/bot-catalog-snapshot', () => ({
  readBots: () => fixtures.bots,
  readBotHostIds: () => LIVE_HOST_IDS,
  readLiveBotHostIds: () => LIVE_HOST_IDS,
  readBotHostState: () => 'live',
  readBotHostListed: () => true,
  readHostBots: (hostId: string) => fixtures.bots.filter((bot) => bot.hostId === hostId),
  readBotItemsNeedingOwner: (bot: Bot) =>
    fixtures.countsByBotKey.get(`${bot.hostId}\u0000${bot.id}`) ?? 0,
  readBotNeedsYouOthersLast: () => 10,
  subscribeToBotChanges: () => () => {}
}))

vi.mock('@/lib/bot-hosts', () => ({
  botRefKey: (ref: { hostId: string; id: string }) => `${ref.hostId}\u0000${ref.id}`,
  botTarget: (ref: { hostId: string }) => ({ kind: 'host', hostId: ref.hostId }),
  callBotRpc: (
    bot: { hostId: string; id: string },
    _method: string,
    _params: Record<string, unknown>
  ): Promise<BotItemsListRead> => {
    fixtures.rpcBotIds.push(bot.id)
    return Promise.resolve({
      items: fixtures.itemsByBotId.get(bot.id) ?? [],
      counts: {},
      seenEventId: 'e1'
    })
  }
}))

vi.mock('@/components/bots/items/use-bot-items-seen-mark', () => ({
  useBotItemsSeenMark: () => 'e1'
}))

vi.mock('../threads/use-agent-pane-threads', async (importOriginal) => ({
  ...(await importOriginal<typeof AgentPaneThreadsModule>()),
  useAllAgentPaneThreads: () => ({
    storeData: {
      acknowledgeAgents: (keys: string[]) => fixtures.acknowledged.push(...keys),
      unacknowledgeAgents: () => {}
    },
    allThreads: fixtures.threads
  })
}))

const { default: ActivityInbox } = await import('./ActivityInbox')
const { useActivityInboxAttention } = await import('./use-activity-inbox-dot')

function makeBot(id: string, name: string, hostId: ExecutionHostId): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture with fields read by ActivityInbox.
  return {
    id,
    hostId,
    name,
    folderWorkspaceId: `fw-${id}`,
    paused: false,
    itemsSeen: 1,
    itemsStale: null,
    handedPairedWorkspaces: []
  } as unknown as Bot
}

function makeItem(uid: string, number: number, title: string): BotItem {
  return makeTestBotItem(number, {
    uid,
    title,
    status: 'needs_you',
    snoozedUntil: null,
    lastActivityAt: 1_800_000_000_000 + number * 1000,
    othersLastEventId: 'e10',
    lastEventId: 'e10'
  })
}

function makeDoneThread(paneKey: string, title: string, hostId?: ExecutionHostId): AgentPaneThread {
  const paneEntry = {
    state: 'done' as const,
    prompt: title,
    updatedAt: 1_800_000_000_000,
    stateStartedAt: 1_800_000_000_000,
    agentType: 'claude' as const,
    paneKey,
    terminalTitle: 'claude',
    stateHistory: []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial thread fixture with fields read by ActivityInbox.
  return {
    paneKey,
    paneTitle: title,
    worktree: {
      id: `wt-${paneKey}`,
      repoId: 'repo-1',
      path: `/tmp/${paneKey}`,
      branch: `branch-${paneKey}`,
      displayName: `Workspace ${paneKey}`,
      ...(hostId ? { hostId } : {})
    },
    repo: null,
    tab: { id: `tab-${paneKey}`, title },
    agentType: 'claude',
    currentAgentState: null,
    currentAgentEntry: null,
    paneEntry,
    responsePreview: `Finished ${title}`,
    latestTimestamp: 1_800_000_000_000,
    latestEvent: null,
    events: [],
    unread: true
  } as unknown as AgentPaneThread
}

function Harness(): React.JSX.Element {
  const [countTarget, setCountTarget] = useState<HTMLSpanElement | null>(null)
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null)
  const [readFilter, setReadFilter] = useState<'all' | 'unread'>('all')
  const attention = useActivityInboxAttention()
  return (
    <TooltipProvider>
      <div data-testid="rail-dot">{String(attention.agents || attention.bots)}</div>
      <div data-testid="header-count" ref={setCountTarget} />
      <div data-testid="header-actions" ref={setActionsTarget} />
      <ActivityInbox
        countTarget={countTarget}
        actionsTarget={actionsTarget}
        readFilter={readFilter}
        setReadFilter={setReadFilter}
      />
    </TooltipProvider>
  )
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('api', { ui: { set: vi.fn().mockResolvedValue(undefined) } })
  const botA = makeBot('bot-a', 'Bot A', HOST_A)
  const botB = makeBot('bot-b', 'Bot B', HOST_B)
  fixtures.bots = [botA, botB]
  fixtures.itemsByBotId = new Map([
    ['bot-a', [makeItem('item-a-1', 1, 'Machine A task 1')]],
    [
      'bot-b',
      [
        makeItem('item-b-1', 2, 'Machine B task 1'),
        makeItem('item-b-2', 3, 'Machine B task 2'),
        makeItem('item-b-3', 4, 'Machine B task 3'),
        makeItem('item-b-4', 5, 'Machine B task 4')
      ]
    ]
  ])
  fixtures.countsByBotKey = new Map([
    [`${HOST_A}\u0000bot-a`, 1],
    [`${HOST_B}\u0000bot-b`, 4]
  ])
  fixtures.threads = []
  fixtures.rpcBotIds = []
  fixtures.acknowledged = []
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    botsVisibleHostIds: null,
    visibleWorkspaceHostIds: null,
    workspaceHostScope: 'all',
    activityInboxStatusFilter: 'attention'
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('ActivityInbox sidebar machine filtering', () => {
  it('filters bot Needs-you items, header count, RPC reads, and rail dot reactively by botsVisibleHostIds', async () => {
    render(<Harness />)

    // Default (all hosts): 1 item on Machine A + 4 items on Machine B = 5 items.
    await waitFor(() => {
      expect(screen.getByTestId('header-count').textContent).toContain('5 items')
    })
    expect(screen.getByText('Machine A task 1')).toBeTruthy()
    expect(screen.getByText('Machine B task 1')).toBeTruthy()
    expect(screen.getByTestId('rail-dot').textContent).toBe('true')

    // Exclude Machine B in Bots -> Hosts: only Machine A's 1 item remains and count updates to 1.
    act(() => {
      useAppStore.setState({ botsVisibleHostIds: ['local', HOST_A] })
    })
    await waitFor(() => {
      expect(screen.getByTestId('header-count').textContent).toContain('1 item')
    })
    expect(screen.getByText('Machine A task 1')).toBeTruthy()
    expect(screen.queryByText('Machine B task 1')).toBeNull()
    expect(screen.getByTestId('rail-dot').textContent).toBe('true')

    // Keep only local (no bots there): list empties and rail dot turns off.
    act(() => {
      useAppStore.setState({ botsVisibleHostIds: ['local'] })
    })
    await waitFor(() => {
      expect(screen.getByText('You’re all caught up')).toBeTruthy()
    })
    expect(screen.getByTestId('header-count').textContent).toContain('0 items')
    expect(screen.getByTestId('rail-dot').textContent).toBe('false')

    // Switch to Machine B only: 4 items appear and rail dot turns back on.
    act(() => {
      useAppStore.setState({ botsVisibleHostIds: [HOST_B] })
    })
    await waitFor(() => {
      expect(screen.getByTestId('header-count').textContent).toContain('4 items')
    })
    expect(screen.queryByText('Machine A task 1')).toBeNull()
    expect(screen.getByText('Machine B task 1')).toBeTruthy()
    expect(screen.getByTestId('rail-dot').textContent).toBe('true')

    // Reset back to All hosts: all 5 items return.
    act(() => {
      useAppStore.setState({ botsVisibleHostIds: null })
    })
    await waitFor(() => {
      expect(screen.getByTestId('header-count').textContent).toContain('5 items')
    })
  })

  it('does not issue Needs-you item RPCs for bots on excluded hosts on initial mount', async () => {
    useAppStore.setState({ botsVisibleHostIds: ['local', HOST_A] })
    render(<Harness />)

    await waitFor(() => {
      expect(screen.getByTestId('header-count').textContent).toContain('1 item')
    })
    expect(fixtures.rpcBotIds).toEqual(['bot-a'])
  })

  it('filters workspace agent entries by visibleWorkspaceHostIds including local fallback for missing hostId', async () => {
    fixtures.countsByBotKey.clear()
    fixtures.threads = [
      makeDoneThread('pane-local', 'Local workspace task'),
      makeDoneThread('pane-a', 'Machine A workspace task', HOST_A),
      makeDoneThread('pane-b', 'Machine B workspace task', HOST_B)
    ]
    useAppStore.setState({
      activityInboxStatusFilter: 'all',
      visibleWorkspaceHostIds: ['local', HOST_A]
    })

    render(<Harness />)

    await waitFor(() => {
      expect(screen.getByTestId('header-count').textContent).toContain('2 items')
    })
    expect(screen.getByText('Local workspace task')).toBeTruthy()
    expect(screen.getByText('Machine A workspace task')).toBeTruthy()
    expect(screen.queryByText('Machine B workspace task')).toBeNull()

    // Switching back to all workspace hosts immediately shows Machine B's workspace task too.
    act(() => {
      useAppStore.setState({ visibleWorkspaceHostIds: null })
    })
    await waitFor(() => {
      expect(screen.getByTestId('header-count').textContent).toContain('3 items')
    })
    expect(screen.getByText('Machine B workspace task')).toBeTruthy()
  })
})
