// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { HostAccessRequest } from '@/lib/bot-access-requests'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { THREADS } from '../sidebar/activity-inbox-v1-data-fixture'
import { botItemActivityMarkKey } from '../../../../../shared/bots/bot-item-activity-marks'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { botRefKey } from '@/lib/bot-hosts'

const HOST_A = toRuntimeExecutionHostId('env_a')
const HOST_B = toRuntimeExecutionHostId('env_b')
const SHARED_HOST = toRuntimeExecutionHostId('env_shared')

const stateMock = vi.hoisted(
  (): {
    bots: Bot[]
    requests: HostAccessRequest[]
    sharedHosts: Set<string>
    sharedHostViews: { environmentId: string; state: 'ready' }[]
    liveHostIds: Set<string>
    botListeners: Set<() => void>
    sharedListeners: Set<() => void>
  } => ({
    bots: [],
    requests: [],
    sharedHosts: new Set(),
    sharedHostViews: [],
    liveHostIds: new Set<string>(),
    botListeners: new Set(),
    sharedListeners: new Set()
  })
)

vi.mock('@/lib/bot-catalog-snapshot', () => ({
  readBots: () => stateMock.bots,
  readBotHostState: () => 'live',
  readBotItemsNeedingOwner: () => 2,
  readBotNeedsYouOthersLast: () => 10,
  readLiveBotHostIds: () => stateMock.liveHostIds,
  readBotHostIds: () => [HOST_A, HOST_B, SHARED_HOST],
  readBotHostListed: () => true,
  readHostBots: (hostId: string) => stateMock.bots.filter((bot) => bot.hostId === hostId),
  subscribeToBotChanges: (listener: () => void) => {
    stateMock.botListeners.add(listener)
    return () => stateMock.botListeners.delete(listener)
  }
}))

vi.mock('@/lib/bot-access-requests', () => ({
  readRequests: () => stateMock.requests,
  useAccessRequests: () => stateMock.requests
}))

vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', () => ({
  isSharedBotHost: (hostId: string) => stateMock.sharedHosts.has(hostId),
  useSharedBotHosts: () => stateMock.sharedHostViews
}))

const { agentEntriesOf } = await import('./activity-inbox-agent-entries')
const { isActivityWorkspaceVisible, isOpenedActivityEntryVisible } =
  await import('./activity-inbox-bot-workspace')
const { useActivityInboxBotSources } = await import('./ActivityInboxBotRows')
const { readActivityInboxAttention, useActivityInboxAttention } =
  await import('./use-activity-inbox-dot')

function makeBot(id: string, hostId: ExecutionHostId, folderWorkspaceId: string): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests read only these Bot fields.
  return {
    id,
    hostId,
    name: `Bot ${id}`,
    folderWorkspaceId,
    chatSessionId: `chat-${id}`,
    paused: false,
    itemsSeen: 1,
    handedPairedWorkspaces: []
  } as unknown as Bot
}

function makeThread(
  paneKey: string,
  overrides: {
    worktreeId: string
    hostId: ExecutionHostId
    state: 'waiting' | 'done'
    unread?: boolean
  }
): AgentPaneThread {
  const base = overrides.state === 'waiting' ? THREADS[0] : THREADS[2]
  return {
    ...base,
    paneKey,
    unread: overrides.unread ?? true,
    worktree: {
      ...base.worktree,
      id: overrides.worktreeId,
      hostId: overrides.hostId
    },
    repo: base.repo ? { ...base.repo, executionHostId: overrides.hostId } : null
  }
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    botsVisibleHostIds: null,
    visibleWorkspaceHostIds: null,
    workspaceHostScope: 'all',
    botItemActivityMarks: {}
  })
  stateMock.bots = [
    makeBot('bA', HOST_A, 'fw-a'),
    makeBot('bB', HOST_B, 'fw-b'),
    makeBot('bS', SHARED_HOST, 'fw-shared')
  ]
  stateMock.sharedHosts = new Set([SHARED_HOST])
  stateMock.sharedHostViews = [{ environmentId: SHARED_HOST, state: 'ready' }]
  stateMock.liveHostIds = new Set<string>([HOST_A, HOST_B, SHARED_HOST])
  stateMock.requests = [
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: request filtering reads only these fields.
    {
      requestId: 'req-b',
      botId: 'bB',
      hostId: HOST_B,
      expiresAt: Date.now() + 60_000,
      createdAt: 1
    } as HostAccessRequest
  ]
})

afterEach(() => {
  cleanup()
  stateMock.bots = []
  stateMock.requests = []
  stateMock.sharedHosts = new Set()
  stateMock.sharedHostViews = []
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('Activity inbox sidebar Hosts filters', () => {
  it('excludes hidden-host bot threads from both entries and hiddenUnread while filtering project threads independently', () => {
    const botBAsk = makeThread('bot-b-ask', {
      worktreeId: folderWorkspaceKey('fw-b'),
      hostId: HOST_B,
      state: 'waiting'
    })
    const botBDone = makeThread('bot-b-done', {
      worktreeId: folderWorkspaceKey('fw-b'),
      hostId: HOST_B,
      state: 'done',
      unread: true
    })
    const projectA = makeThread('proj-a', {
      worktreeId: 'wt-proj-a',
      hostId: HOST_A,
      state: 'done'
    })
    const projectB = makeThread('proj-b', {
      worktreeId: 'wt-proj-b',
      hostId: HOST_B,
      state: 'done'
    })

    // Hide HOST_B in Bots while keeping all project hosts visible: bot B is excluded completely (no Mark all read leak).
    useAppStore.setState({ botsVisibleHostIds: [HOST_A], visibleWorkspaceHostIds: null })
    const botFiltered = agentEntriesOf(
      [botBAsk, botBDone, projectA, projectB],
      stateMock.bots,
      new WeakMap()
    )
    expect(botFiltered.entries.map((e) => e.thread.paneKey)).toEqual(['proj-a', 'proj-b'])
    expect(botFiltered.hiddenUnread).toEqual([])

    // Hide HOST_B in Projects while keeping all bots visible: project B is excluded; bot B ask stays and done is hiddenUnread.
    useAppStore.setState({ botsVisibleHostIds: null, visibleWorkspaceHostIds: [HOST_A] })
    const projFiltered = agentEntriesOf(
      [botBAsk, botBDone, projectA, projectB],
      stateMock.bots,
      new WeakMap()
    )
    expect(projFiltered.entries.map((e) => e.thread.paneKey)).toEqual(['bot-b-ask', 'proj-a'])
    expect(projFiltered.hiddenUnread.map((t) => t.paneKey)).toEqual(['bot-b-done'])

    // Legacy workspaceHostScope applies when visibleWorkspaceHostIds is null.
    useAppStore.setState({
      botsVisibleHostIds: null,
      visibleWorkspaceHostIds: null,
      workspaceHostScope: HOST_A
    })
    const legacyFiltered = agentEntriesOf([projectA, projectB], stateMock.bots, new WeakMap())
    expect(legacyFiltered.entries.map((e) => e.thread.paneKey)).toEqual(['proj-a'])
  })

  it('filters hidden-host bots and access requests in useActivityInboxBotSources and reacts to filter changes', () => {
    useAppStore.setState({ botsVisibleHostIds: [HOST_A] })
    const { result } = renderHook(() => useActivityInboxBotSources())
    expect(result.current.bots.map(({ bot }) => bot.id)).toEqual(['bA', 'bS'])
    expect(result.current.requests).toEqual([])

    act(() => {
      useAppStore.setState({ botsVisibleHostIds: [HOST_A, HOST_B] })
    })
    expect(result.current.bots.map(({ bot }) => bot.id)).toEqual(['bA', 'bB', 'bS'])
    expect(result.current.requests.map((r) => r.requestId)).toEqual(['req-b'])
  })

  it('keeps Activity attention dark when only hidden hosts have bot Needs-you items, marks, or access requests', () => {
    const botB = makeBot('bB', HOST_B, 'fw-b')
    stateMock.bots = [botB]
    useAppStore.setState({
      botsVisibleHostIds: [HOST_A],
      botItemActivityMarks: {
        [botItemActivityMarkKey(botB.hostId, botB.id, 'item-1')]: { unread: 10 }
      }
    })
    expect(readActivityInboxAttention(useAppStore.getState())).toBe(false)

    const { result } = renderHook(() => useActivityInboxAttention())
    expect(result.current).toEqual({ agents: false, bots: false, unreadMarkBotKeys: '' })

    act(() => {
      useAppStore.setState({ botsVisibleHostIds: [HOST_A, HOST_B] })
    })
    expect(result.current.bots).toBe(true)
    expect(result.current.unreadMarkBotKeys).toBe(botRefKey(botB))
    expect(readActivityInboxAttention(useAppStore.getState())).toBe(true)
  })

  it('uses entry.connectionId for twin worktree IDs and qualifies unknown-worktree bot fallback by host', () => {
    const sshA = toSshExecutionHostId('ssh-a')
    const sshB = toSshExecutionHostId('ssh-b')
    const sharedWorktree = {
      id: 'wt-twin',
      repoId: 'repo-a',
      hostId: sshA
    }
    const baseState = useAppStore.getState()
    const twinState = {
      ...baseState,
      botsVisibleHostIds: [HOST_A],
      visibleWorkspaceHostIds: [sshA],
      getKnownWorktreeById: (id: string, hostId?: ExecutionHostId) =>
        id !== 'wt-twin'
          ? undefined
          : hostId === sshB
            ? { ...sharedWorktree, repoId: 'repo-b', hostId: sshB }
            : sharedWorktree
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests pass minimal twin-worktree state.
    const state = twinState as unknown as ReturnType<typeof useAppStore.getState>
    expect(isActivityWorkspaceVisible(state, [], 'wt-twin', { connectionId: 'ssh-b' })).toBe(false)
    expect(isActivityWorkspaceVisible(state, [], 'wt-twin', { connectionId: 'ssh-a' })).toBe(true)

    const hostACollidingThread = makeThread('host-a-unknown', {
      worktreeId: folderWorkspaceKey('fw-b'),
      hostId: HOST_A,
      state: 'waiting'
    })
    useAppStore.setState({ botsVisibleHostIds: [HOST_A], visibleWorkspaceHostIds: [HOST_A] })
    const result = agentEntriesOf([hostACollidingThread], stateMock.bots, new WeakMap())
    expect(result.entries.map((e) => e.thread.paneKey)).toEqual(['host-a-unknown'])
  })

  it('judges opened row visibility from live ownership', () => {
    const botB = makeBot('bB', HOST_B, 'fw-b')
    const thread = makeThread('late-owner', {
      worktreeId: folderWorkspaceKey('fw-b'),
      hostId: HOST_B,
      state: 'waiting'
    })
    useAppStore.setState({ botsVisibleHostIds: [HOST_A], visibleWorkspaceHostIds: [HOST_B] })
    const openedSnapshot = {
      kind: 'agent' as const,
      key: 'agent:late-owner',
      at: 1,
      thread,
      ask: true,
      read: false,
      bot: null
    }
    expect(
      isOpenedActivityEntryVisible(openedSnapshot, useAppStore.getState(), [botB], [thread])
    ).toBe(false)
  })

  it('disambiguates twin SSH/local and runtime worktrees when entry.connectionId is null', () => {
    const sshHidden = toSshExecutionHostId('ssh-hidden')
    const rtVisible = toRuntimeExecutionHostId('env-visible')
    const rtHidden = toRuntimeExecutionHostId('env-hidden')
    const baseState = useAppStore.getState()
    const twinSshLocal = {
      ...baseState,
      botsVisibleHostIds: [LOCAL_EXECUTION_HOST_ID],
      visibleWorkspaceHostIds: [LOCAL_EXECUTION_HOST_ID],
      worktreesByRepo: {
        'repo-ssh': [{ id: 'wt-twin', repoId: 'repo-ssh', hostId: sshHidden }],
        'repo-local': [{ id: 'wt-twin', repoId: 'repo-local', hostId: LOCAL_EXECUTION_HOST_ID }]
      },
      getKnownWorktreeById: (id: string, hostId?: ExecutionHostId) =>
        id !== 'wt-twin'
          ? undefined
          : hostId === LOCAL_EXECUTION_HOST_ID
            ? { id: 'wt-twin', repoId: 'repo-local', hostId: LOCAL_EXECUTION_HOST_ID }
            : { id: 'wt-twin', repoId: 'repo-ssh', hostId: sshHidden }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests pass minimal twin-worktree state.
    const sshLocalState = twinSshLocal as unknown as ReturnType<typeof useAppStore.getState>
    expect(
      isActivityWorkspaceVisible(
        sshLocalState,
        [],
        'wt-twin',
        { connectionId: null },
        'tab-1:leaf-1',
        'pty-local-1'
      )
    ).toBe(true)
    expect(isActivityWorkspaceVisible(sshLocalState, [], 'wt-twin', { connectionId: null })).toBe(
      true
    )

    const twinRuntime = {
      ...baseState,
      botsVisibleHostIds: [rtVisible],
      visibleWorkspaceHostIds: [rtVisible],
      worktreesByRepo: {
        'repo-hidden': [{ id: 'wt-rt', repoId: 'repo-hidden', hostId: rtHidden }],
        'repo-visible': [{ id: 'wt-rt', repoId: 'repo-visible', hostId: rtVisible }]
      },
      getKnownWorktreeById: (id: string, hostId?: ExecutionHostId) =>
        id !== 'wt-rt'
          ? undefined
          : hostId === rtVisible
            ? { id: 'wt-rt', repoId: 'repo-visible', hostId: rtVisible }
            : { id: 'wt-rt', repoId: 'repo-hidden', hostId: rtHidden }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests pass minimal twin-worktree state.
    const runtimeState = twinRuntime as unknown as ReturnType<typeof useAppStore.getState>
    expect(
      isActivityWorkspaceVisible(
        runtimeState,
        [],
        'wt-rt',
        { connectionId: null },
        'tab-1:leaf-1',
        toRemoteRuntimePtyId('term-1', 'env-hidden')
      )
    ).toBe(false)
    expect(
      isActivityWorkspaceVisible(
        runtimeState,
        [],
        'wt-rt',
        { connectionId: null },
        'tab-1:leaf-1',
        toRemoteRuntimePtyId('term-1', 'env-visible')
      )
    ).toBe(true)
    expect(isActivityWorkspaceVisible(runtimeState, [], 'wt-rt', { connectionId: null })).toBe(true)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests pass minimal twin-worktree state.
    const bothHiddenState = {
      ...twinRuntime,
      botsVisibleHostIds: [LOCAL_EXECUTION_HOST_ID],
      visibleWorkspaceHostIds: [LOCAL_EXECUTION_HOST_ID]
    } as unknown as ReturnType<typeof useAppStore.getState>
    expect(isActivityWorkspaceVisible(bothHiddenState, [], 'wt-rt', { connectionId: null })).toBe(
      false
    )
  })

  it('recomputes agent attention when unifiedTabsByWorktree changes tab executionHostId without an epoch bump', () => {
    const initial = useAppStore.getState()
    const now = Date.now()
    const leafId = '11111111-1111-4111-8111-111111111111'
    const paneKey = `tab-1:${leafId}`
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test provides the minimal AgentStatusEntry fields read by paneAttention and projection.
    const waitingEntry = {
      paneKey,
      worktreeId: 'wt-route',
      tabId: 'tab-1',
      state: 'waiting',
      prompt: 'approve?',
      updatedAt: now,
      stateStartedAt: now,
      stateHistory: [],
      connectionId: null
    } as unknown as NonNullable<ReturnType<typeof initial.agentStatusByPaneKey.get>>
    const makeUnifiedTabs = (executionHostId: ExecutionHostId) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: routing reads only contentType, entityId, id, and executionHostId.
      ({
        'wt-route': [
          {
            id: 'utab-1',
            contentType: 'terminal',
            entityId: 'tab-1',
            executionHostId
          }
        ]
      }) as unknown as typeof initial.unifiedTabsByWorktree

    useAppStore.setState({
      visibleWorkspaceHostIds: [HOST_A],
      botsVisibleHostIds: [HOST_A],
      tabsByWorktree: {
        'wt-route': [
          {
            id: 'tab-1',
            ptyId: 'pty-1',
            worktreeId: 'wt-route',
            title: 'Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      ptyIdsByTabId: { 'tab-1': ['pty-1'] },
      terminalLayoutsByTabId: {
        'tab-1': {
          root: { type: 'leaf', leafId },
          activeLeafId: leafId,
          expandedLeafId: null,
          ptyIdsByLeafId: { [leafId]: 'pty-1' }
        }
      },
      agentStatusByPaneKey: initial.agentStatusByPaneKey.replace([[paneKey, waitingEntry]]),
      unifiedTabsByWorktree: makeUnifiedTabs(HOST_B)
    })
    const epochBefore = useAppStore.getState().agentStatusEpoch
    const { result } = renderHook(() => useActivityInboxAttention())
    expect(result.current.agents).toBe(false)

    act(() => {
      useAppStore.setState({ unifiedTabsByWorktree: makeUnifiedTabs(HOST_A) })
    })
    expect(useAppStore.getState().agentStatusEpoch).toBe(epochBefore)
    expect(result.current.agents).toBe(true)
  })
})
