// A moved project's chats through startup's session read, the host's layout and its first full list.
import { afterEach, expect, it, vi } from 'vitest'
import {
  createFakeLayoutStreams,
  runtimeEnvironment,
  runtimeStatusEntry,
  serverLayout,
  settle
} from '../../runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
const mocks = vi.hoisted((): { streams: ReturnType<typeof createFakeLayoutStreams> | null } => ({
  streams: null
}))
vi.mock('../../runtime/workspace-layout/frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    ...args: Parameters<ReturnType<typeof createFakeLayoutStreams>['subscribe']>
  ) => mocks.streams!.subscribe(...args)
}))
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import type { PublishedTab } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { installServerLayoutFrames } from '../../runtime/workspace-layout/server/server-layout-frames'
import { resolveStructuredAgentSessionOwner } from '../../runtime/native-chat/session-ownership/structured-agent-session-owner'
import { fetchWorkspaceSessionWithRuntimeHostOwners } from '../../lib/workspace/persistence/workspace-session-host-hydration'
import {
  ENV,
  WT,
  makeSnapshot,
  makeState,
  resetWebSessionTabsSyncTestState
} from '../../runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { applyWebSessionTabsSnapshot } from '../../runtime/web-session-tabs-sync/snapshots/snapshot-api'
import { useAppStore } from '../index'
import { mergeFetchedWorktrees } from '../slices/worktrees/listing/fetched-worktree-merge'
import { wslMovedSessionReadApi } from './wsl-moved-local-session-rows'
import { collectWslMovedWorkspaceKeysFromSession } from './wsl-moved-projects'

const HOST: ExecutionHostId = 'runtime:wsl%3AUbuntu'
const OLD_KEY = 'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo'
const HOST_KEY = 'repo-1::/home/dev/repo'
const moved: WslMovedProject = {
  kind: 'repo',
  id: 'repo-1',
  displayName: 'repo',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo',
  distro: 'Ubuntu',
  localChatIds: ['kept-chat']
}

function partition(key: string, host: ExecutionHostId, chats: string[]): WorkspaceSessionState {
  return {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: { [key]: [] },
    terminalLayoutsByTabId: {},
    unifiedTabs: {
      [key]: chats.map((entityId, sortOrder) => ({
        id: `tab-${entityId}`,
        entityId,
        groupId: 'g1',
        worktreeId: key,
        contentType: 'agent-session' as const,
        agentSessionAgent: 'claude' as const,
        label: 'Claude Chat',
        customLabel: null,
        color: null,
        sortOrder,
        createdAt: 0,
        executionHostId: host
      }))
    },
    tabGroups: {
      [key]: [
        {
          id: 'g1',
          worktreeId: key,
          activeTabId: `tab-${chats[0]}`,
          tabOrder: chats.map((id) => `tab-${id}`)
        }
      ]
    },
    tabGroupLayouts: { [key]: { type: 'leaf', groupId: 'g1' } }
  }
}

const chatsIn = (key: string) =>
  (useAppStore.getState().unifiedTabsByWorktree[key] ?? []).map(({ entityId }) => entityId)

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

async function hydrateMovedProject(): Promise<void> {
  vi.stubGlobal('window', {
    api: { worktrees: { forgetRemovedForExecutionHost: async () => {} } },
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {}
  })
  const repo = {
    id: 'repo-1',
    path: '/home/dev/repo',
    displayName: 'repo',
    badgeColor: '#000',
    addedAt: 0,
    executionHostId: HOST
  }
  useAppStore.setState({
    repos: [repo],
    wslMovedProjects: [moved],
    runtimeEnvironments: [runtimeEnvironment('wsl:Ubuntu', 'r1', 1)]
  })
  const partitions = {
    local: partition(OLD_KEY, 'local', ['kept-chat']),
    host: partition(HOST_KEY, HOST, ['kept-chat', 'host-chat'])
  }
  const read = await fetchWorkspaceSessionWithRuntimeHostOwners(
    wslMovedSessionReadApi([moved], {
      get: async (hostId) => structuredClone(hostId ? partitions.host : partitions.local)
    }),
    [repo],
    [HOST]
  )
  const options = {
    wslMovedChatWorkspaceKeys: collectWslMovedWorkspaceKeysFromSession(
      read.session,
      [moved],
      read.runtimeHostIdByWorkspaceSessionKey
    )
  }
  useAppStore.getState().hydrateWorkspaceSession(read.session, { ...read, ...options })
  useAppStore.getState().hydrateTabsSession(read.session, options)
}

it('keeps a moved chat through the host’s first full worktree list, owned by this computer', async () => {
  await hydrateMovedProject()
  // Main's layout frames put the retained row back, which is what made the list drop it.
  useAppStore.setState((state) => ({
    tabsByWorktree: { ...state.tabsByWorktree, [OLD_KEY]: [] }
  }))
  expect(chatsIn(OLD_KEY)).toEqual(['kept-chat'])
  expect(chatsIn(HOST_KEY)).toEqual(['host-chat'])

  mergeFetchedWorktrees(useAppStore.setState, useAppStore.getState, {
    repoId: 'repo-1',
    hostId: HOST,
    ownerWasMissingAtStart: false,
    requestStartedWorktrees: undefined,
    requestStartedDetectedWorktrees: undefined,
    setup: undefined,
    refresh: {
      status: 'admitted',
      executionHostId: HOST,
      repoKind: 'git',
      result: {
        repoId: 'repo-1',
        repoKind: 'git',
        authoritative: true,
        source: 'git',
        worktrees: []
      }
    }
  })

  expect(chatsIn(OLD_KEY)).toEqual(['kept-chat'])
  expect(resolveStructuredAgentSessionOwner(useAppStore.getState(), OLD_KEY)).toBe('local')
})

it('draws the host’s own chat but not its dead copy of a chat kept here', async () => {
  await hydrateMovedProject()
  // The first listing of moved projects can come back without the chats' ids.
  useAppStore.setState({ wslMovedProjects: [{ ...moved, localChatIds: undefined }] })
  const streams = createFakeLayoutStreams()
  mocks.streams = streams
  const uninstall = installServerLayoutFrames(useAppStore)
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([['wsl:Ubuntu', runtimeStatusEntry('r1', true)]])
  })
  await settle()
  const chat = (entityId: string): PublishedTab => ({
    id: `tab-${entityId}`,
    kind: 'agent-session',
    entityId,
    executionHostId: 'local',
    customTitle: null,
    color: null,
    createdAt: 0
  })
  streams.send(streams.openTo('wsl:Ubuntu'), {
    type: 'snapshot',
    seq: 1,
    epoch: 'e1',
    workspaces: [
      {
        key: HOST_KEY,
        layout: serverLayout([chat('kept-chat'), chat('host-chat'), chat('new-host-chat')])
      }
    ]
  })
  await settle()
  expect(chatsIn(HOST_KEY)).toContain('kept-chat')

  useAppStore.setState({ wslMovedProjects: [moved] })
  await settle()
  expect(chatsIn(HOST_KEY)).toEqual(['host-chat', 'new-host-chat'])
  uninstall()
})

it('leaves the dead copy out of an older host’s tab list too', () => {
  const row = (sessionId: string) => ({
    type: 'agent-session' as const,
    id: `tab-${sessionId}`,
    sessionId,
    agent: 'claude' as const,
    title: 'Claude Chat',
    isActive: false
  })
  const next = applyWebSessionTabsSnapshot(
    makeState({ wslMovedProjects: [moved] }),
    makeSnapshot([row('kept-chat'), row('host-chat')]),
    ENV
  )
  resetWebSessionTabsSyncTestState()
  expect(next.unifiedTabsByWorktree?.[WT]?.map(({ entityId }) => entityId)).toEqual(['host-chat'])
})

it('lists a chat kept here after the move, though the project itself is unchanged', async () => {
  const listWslMoved = vi.fn(async () => [moved])
  vi.stubGlobal('window', { api: { repos: { listWslMoved } } })
  useAppStore.setState({ wslMovedProjects: [] })
  await useAppStore.getState().fetchWslMovedProjects()
  listWslMoved.mockResolvedValue([{ ...moved, localChatIds: ['kept-chat', 'later-chat'] }])
  await useAppStore.getState().fetchWslMovedProjects()
  expect(useAppStore.getState().wslMovedProjects[0]?.localChatIds).toEqual([
    'kept-chat',
    'later-chat'
  ])
})
