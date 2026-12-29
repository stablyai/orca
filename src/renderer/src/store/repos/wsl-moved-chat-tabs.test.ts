// A moved project's chats through startup's session read, the host's layout and its first full list.
import { afterEach, expect, it, vi } from 'vitest'
import type { createFakeLayoutStreams } from '../../runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { runtimeEnvironment } from '../../runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
const mocks = vi.hoisted((): { streams: ReturnType<typeof createFakeLayoutStreams> | null } => ({
  streams: null
}))
vi.mock('../../runtime/workspace-layout/frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    ...args: Parameters<ReturnType<typeof createFakeLayoutStreams>['subscribe']>
  ) => mocks.streams!.subscribe(...args)
}))
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { applyWorkspaceSessionEntriesPatch } from '../../../../shared/workspace-session/workspace-session-entries-patch'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import { resolveStructuredAgentSessionOwner } from '../../runtime/native-chat/session-ownership/structured-agent-session-owner'
import { fetchWorkspaceSessionWithRuntimeHostOwners } from '../../lib/workspace/persistence/workspace-session-host-hydration'
import { windowViewPatchForMain } from '../../../../main/persistence/window-save-view'
import { hydrateStartupSessionStores } from '../../app-shell/startup/startup-session-stores'
import { forgetWindowLayoutCopies } from '../../lib/workspace/persistence/main-owned-session-saves'
import { registerSessionWriteBaselineRunner } from '../../lib/workspace/persistence/window-layout-copy-state'
import { windowAcknowledgedSessionEntries } from '../../lib/workspace/persistence/workspace-session-acknowledged-entries'
import type { SessionApi } from '../../lib/workspace/persistence/workspace-session-host-persistence'
import { subscribeWorkspaceSessionHostWrites } from '../../lib/workspace/persistence/workspace-session-host-write-subscriber'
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
  const { remoteBrowserPageHandlesByPageId } = useAppStore.getState()
  useAppStore.setState({ ...useAppStore.getInitialState(), remoteBrowserPageHandlesByPageId }, true)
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

it('keeps the saved files of a moved project whose list first arrives between the session read and hydration', async () => {
  const chats = partition(OLD_KEY, 'local', ['kept-chat'])
  const file = `${moved.path}\\a.ts`
  const chat = chats.unifiedTabs![OLD_KEY]![0]!
  let stored: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    ...chats,
    unifiedTabs: {
      [OLD_KEY]: [
        chat,
        { ...chat, id: 'file', entityId: file, contentType: 'editor', label: 'a.ts', sortOrder: 1 }
      ]
    },
    tabGroups: {
      [OLD_KEY]: [{ ...chats.tabGroups![OLD_KEY]![0]!, tabOrder: [chat.id, 'file'] }]
    },
    openFilesByWorktree: {
      [OLD_KEY]: [
        {
          filePath: file,
          relativePath: 'a.ts',
          worktreeId: OLD_KEY,
          language: 'typescript',
          dirtyDraftContent: 'not saved yet'
        }
      ]
    }
  }
  const otherFile = {
    id: '/notes/b.ts',
    filePath: '/notes/b.ts',
    relativePath: 'b.ts',
    worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    language: 'typescript',
    mode: 'edit' as const,
    isDirty: false
  }
  const savedFile = () => ({
    name: stored.unifiedTabs?.[OLD_KEY]?.find(({ id }) => id === 'file')?.label,
    text: stored.openFilesByWorktree?.[OLD_KEY]?.[0]?.dirtyDraftContent
  })
  const save = (
    patch: Parameters<SessionApi['patch']>[0],
    view: Parameters<SessionApi['patch']>[2]
  ) => {
    stored = { ...stored, ...windowViewPatchForMain(stored, patch, 'local', view).patch }
  }
  let reload: Promise<void> | undefined
  let finishReload = (): void => {}
  const session: SessionApi = {
    get: async () => {
      await reload
      return structuredClone(stored)
    },
    patch: async (patch, _hostId, view) => save(patch, view),
    patchEntries: async (patch, _hostId, view) => {
      save(applyWorkspaceSessionEntriesPatch(stored, patch), view)
      return { status: 'applied' }
    }
  }
  const reads = vi.fn(async (): Promise<WslMovedProject[]> => [moved])
  for (let failure = 0; failure < 3; failure++) {
    reads.mockRejectedValueOnce(new Error('unreadable'))
  }
  const onFocus = new Set<() => void>()
  vi.stubGlobal('window', {
    api: { session, repos: { listWslMoved: reads } },
    dispatchEvent: () => true,
    addEventListener: (event: string, listener: () => void) =>
      event === 'focus' && onFocus.add(listener),
    removeEventListener: (_event: string, listener: () => void) => onFocus.delete(listener)
  })
  vi.spyOn(console, 'warn').mockReturnValue()
  vi.useFakeTimers()
  let flushNow = async (): Promise<void> => {}
  const stopSaving = subscribeWorkspaceSessionHostWrites({
    store: useAppStore,
    api: session,
    acknowledged: windowAcknowledgedSessionEntries,
    onReady: (controls) => {
      flushNow = controls.flushNow
      registerSessionWriteBaselineRunner(controls)
    }
  })
  try {
    const failed = useAppStore.getState().fetchWslMovedProjects()
    await vi.advanceTimersByTimeAsync(2_000)
    await failed
    expect(onFocus.size).toBe(1)
    const read = await fetchWorkspaceSessionWithRuntimeHostOwners(
      wslMovedSessionReadApi(useAppStore.getState().wslMovedProjects, session),
      []
    )
    reload = new Promise((resolve) => (finishReload = resolve))
    onFocus.forEach((listener) => listener())
    await vi.dynamicImportSettled()
    await vi.advanceTimersByTimeAsync(0)
    expect(reads).toHaveBeenCalledTimes(4)

    hydrateStartupSessionStores(
      useAppStore.getState(),
      read,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hydration only starts the streams.
      { startHydratedWorkspaceLayoutStreams: () => {} } as never
    )
    // Any tab elsewhere makes the first save send the tab and file fields whole.
    const elsewhere = partition(FLOATING_TERMINAL_WORKTREE_ID, 'local', ['other-chat'])
    const { unifiedTabsByWorktree, groupsByWorktree, openFiles } = useAppStore.getState()
    useAppStore.setState({
      workspaceSessionReady: true,
      hydrationSucceeded: true,
      unifiedTabsByWorktree: { ...unifiedTabsByWorktree, ...elsewhere.unifiedTabs },
      groupsByWorktree: { ...groupsByWorktree, ...elsewhere.tabGroups },
      openFiles: [...openFiles, otherFile]
    })
    await flushNow()
    expect(savedFile()).toEqual({ name: 'a.ts', text: 'not saved yet' })

    finishReload()
    await vi.waitFor(() => expect(chatsIn(OLD_KEY)).toEqual(['kept-chat']))
    expect(onFocus.size).toBe(0)
  } finally {
    stopSaving()
    registerSessionWriteBaselineRunner(null)
    windowAcknowledgedSessionEntries.forget()
    forgetWindowLayoutCopies()
    vi.useRealTimers()
    vi.restoreAllMocks()
  }
})
