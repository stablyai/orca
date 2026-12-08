import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { Tab, TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { BrowserWorkspace } from '../../../../shared/browser/workspaces/browser-workspace-types'
import type {
  PersistedBrowserPage,
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../shared/workspace-session/workspace-session-state-types'
import { applyWorkspaceSessionEntriesPatch } from '../../../../shared/workspace-session/workspace-session-entries-patch'
import { useAppStore } from '@/store/index'
import { AcknowledgedWorkspaceSessionEntries } from '@/lib/workspace/persistence/workspace-session-acknowledged-entries'
import { subscribeWorkspaceSessionHostWrites } from '@/lib/workspace/persistence/workspace-session-host-write-subscriber'
import type { SessionApi } from '@/lib/workspace/persistence/workspace-session-host-persistence'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { teammateViewHostId } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { createWindowOwnershipMoveInRehydrator } from './window-ownership-move-in-rehydrator'

const SHARED_BOT_HOST = toRuntimeExecutionHostId('shared-bot-fc65aae6-2865-477e-8b8b-97a37f55faa0')
const SHARED_BOT_FOLDER = 'folder:61e6c999-e779-4b3b-b284-2180ef0dc1c9'
const LOCAL_WS = 'folder:local-other-workspace'

function makeUnifiedTab(
  id: string,
  entityId: string,
  worktreeId: string,
  groupId: string,
  contentType: Tab['contentType'],
  label: string
): Tab {
  return {
    id,
    entityId,
    worktreeId,
    groupId,
    contentType,
    label,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 100
  }
}

function makeGroup(id: string, worktreeId: string, tabOrder: string[]): TabGroup {
  return {
    id,
    worktreeId,
    activeTabId: tabOrder[0] ?? null,
    tabOrder,
    recentTabIds: []
  }
}

function makeBrowserTab(
  id: string,
  worktreeId: string,
  url: string,
  title: string
): BrowserWorkspace {
  return {
    id,
    worktreeId,
    url,
    title,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 100
  }
}

function makeBrowserPage(
  id: string,
  workspaceId: string,
  worktreeId: string,
  url: string
): PersistedBrowserPage {
  return {
    id,
    workspaceId,
    worktreeId,
    url,
    title: url,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 100
  }
}

describe('createWindowOwnershipMoveInRehydrator (item 769)', () => {
  const initialStoreState = useAppStore.getState()

  beforeEach(() => {
    vi.useFakeTimers()
    useAppStore.setState(initialStoreState, true)
  })

  afterEach(() => {
    vi.useRealTimers()
    useAppStore.setState(initialStoreState, true)
  })

  it('holds writes and re-hydrates runtime-partition session fields when ownership moves back to main after a bot window closed 3 browser tabs', async () => {
    const homeGroupId = `headless-terminals:${SHARED_BOT_FOLDER}`
    const localGroupId = `headless-terminals:${LOCAL_WS}`
    const homeTab = makeUnifiedTab(
      'structured-agent-session-home',
      'home-session',
      SHARED_BOT_FOLDER,
      homeGroupId,
      'agent-session',
      'Home'
    )
    const staleBrowserTabs = [
      makeBrowserTab('bw-1', SHARED_BOT_FOLDER, 'https://linear.app/1', 'Linear'),
      makeBrowserTab('bw-2', SHARED_BOT_FOLDER, 'https://linear.app/2', 'Linear'),
      makeBrowserTab('bw-3', SHARED_BOT_FOLDER, 'https://www.google.com/search?q=mobbin', 'mobbin')
    ]
    const staleBrowserPages: Record<string, PersistedBrowserPage[]> = {
      'bw-1': [makeBrowserPage('bp-1', 'bw-1', SHARED_BOT_FOLDER, 'https://linear.app/1')],
      'bw-2': [makeBrowserPage('bp-2', 'bw-2', SHARED_BOT_FOLDER, 'https://linear.app/2')],
      'bw-3': [
        makeBrowserPage('bp-3', 'bw-3', SHARED_BOT_FOLDER, 'https://www.google.com/search?q=mobbin')
      ]
    }
    const staleUnifiedTabs = [
      homeTab,
      makeUnifiedTab('bt-1', 'bw-1', SHARED_BOT_FOLDER, homeGroupId, 'browser', 'Linear'),
      makeUnifiedTab('bt-2', 'bw-2', SHARED_BOT_FOLDER, homeGroupId, 'browser', 'Linear'),
      makeUnifiedTab('bt-3', 'bw-3', SHARED_BOT_FOLDER, homeGroupId, 'browser', 'mobbin')
    ]
    const staleTerminalTab = {
      id: 'term-stale',
      ptyId: null,
      worktreeId: SHARED_BOT_FOLDER,
      title: 'Stale shell',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 90
    }
    const cleanTerminalTab = {
      id: 'term-clean',
      ptyId: null,
      worktreeId: SHARED_BOT_FOLDER,
      title: 'Clean shell',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 110
    }
    const staleGroup = makeGroup(homeGroupId, SHARED_BOT_FOLDER, [
      homeTab.id,
      'bt-1',
      'bt-2',
      'bt-3'
    ])
    const cleanGroup = makeGroup(homeGroupId, SHARED_BOT_FOLDER, [homeTab.id])
    const hydratedCleanGroup: TabGroup = ORCA_LAYOUT_OWNER_IS_MAIN
      ? cleanGroup
      : { ...cleanGroup, recentTabIds: [homeTab.id] }

    // Unrelated local workspace that must stay completely untouched by runtime move-in rehydration.
    const localBrowserTab = makeBrowserTab('bw-local', LOCAL_WS, 'https://orca.dev', 'Orca')
    const localBrowserPage = makeBrowserPage('bp-local', 'bw-local', LOCAL_WS, 'https://orca.dev')
    const localUnifiedTab = makeUnifiedTab(
      'bt-local',
      'bw-local',
      LOCAL_WS,
      localGroupId,
      'browser',
      'Orca'
    )
    const localGroup = makeGroup(localGroupId, LOCAL_WS, [localUnifiedTab.id])

    // 1. Main starts with the 3 browser tabs in folder:61e6c999 on the shared-bot runtime host.
    useAppStore.setState({
      workspaceSessionReady: true,
      hydrationSucceeded: true,
      activeWorktreeId: LOCAL_WS,
      activeWorkspaceKey: LOCAL_WS,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      folderWorkspaces: [
        {
          id: SHARED_BOT_FOLDER.slice('folder:'.length),
          projectGroupId: 'pg-shared-bot',
          name: 'Shared Bot',
          folderPath: '/shared/bot',
          executionHostId: SHARED_BOT_HOST,
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 1,
          createdAt: 1,
          updatedAt: 1
        },
        {
          id: LOCAL_WS.slice('folder:'.length),
          projectGroupId: 'pg-local',
          name: 'Local Folder',
          folderPath: '/local/other',
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 1,
          lastActivityAt: 1,
          createdAt: 1,
          updatedAt: 1
        }
      ],
      projectGroups: [
        {
          id: 'pg-shared-bot',
          name: 'Shared Bot Group',
          parentPath: null,
          executionHostId: SHARED_BOT_HOST,
          parentGroupId: null,
          createdFrom: 'manual',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          createdAt: 1,
          updatedAt: 1
        },
        {
          id: 'pg-local',
          name: 'Local Group',
          parentPath: null,
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          parentGroupId: null,
          createdFrom: 'manual',
          tabOrder: 1,
          isCollapsed: false,
          color: null,
          createdAt: 1,
          updatedAt: 1
        }
      ],
      tabsByWorktree: {
        [SHARED_BOT_FOLDER]: [staleTerminalTab]
      },
      unifiedTabsByWorktree: {
        [SHARED_BOT_FOLDER]: staleUnifiedTabs,
        [LOCAL_WS]: [localUnifiedTab]
      },
      groupsByWorktree: {
        [SHARED_BOT_FOLDER]: [staleGroup],
        [LOCAL_WS]: [localGroup]
      },
      activeGroupIdByWorktree: {
        [SHARED_BOT_FOLDER]: homeGroupId,
        [LOCAL_WS]: localGroupId
      },
      layoutByWorktree: {
        [SHARED_BOT_FOLDER]: { type: 'leaf', groupId: homeGroupId },
        [LOCAL_WS]: { type: 'leaf', groupId: localGroupId }
      },
      activeTabIdByWorktree: {
        [SHARED_BOT_FOLDER]: staleTerminalTab.id,
        [LOCAL_WS]: localUnifiedTab.id
      },
      browserTabsByWorktree: {
        [SHARED_BOT_FOLDER]: staleBrowserTabs,
        [LOCAL_WS]: [localBrowserTab]
      },
      browserPagesByWorkspace: {
        ...staleBrowserPages,
        'bw-local': [localBrowserPage]
      },
      activeBrowserTabIdByWorktree: {
        [SHARED_BOT_FOLDER]: 'bw-3',
        [LOCAL_WS]: 'bw-local'
      }
    })

    // Main's persisted store after the popped-out bot window closed all 3 browser tabs.
    const cleanPersistedRuntimeSession: WorkspaceSessionState = {
      activeRepoId: null,
      activeWorktreeId: null,
      activeTabId: null,
      tabsByWorktree: { [SHARED_BOT_FOLDER]: [cleanTerminalTab] },
      terminalLayoutsByTabId: {},
      unifiedTabs: { [SHARED_BOT_FOLDER]: [homeTab] },
      tabGroups: { [SHARED_BOT_FOLDER]: [cleanGroup] },
      tabGroupLayouts: { [SHARED_BOT_FOLDER]: { type: 'leaf', groupId: homeGroupId } },
      activeGroupIdByWorktree: { [SHARED_BOT_FOLDER]: homeGroupId },
      activeTabIdByWorktree: { [SHARED_BOT_FOLDER]: cleanTerminalTab.id },
      browserTabsByWorktree: {},
      browserPagesByWorkspace: {},
      activeBrowserTabIdByWorktree: {}
    }
    const persistedByHost = new Map<ExecutionHostId, WorkspaceSessionState>([
      [SHARED_BOT_HOST, cleanPersistedRuntimeSession],
      [
        LOCAL_EXECUTION_HOST_ID,
        {
          activeRepoId: null,
          activeWorktreeId: LOCAL_WS,
          activeTabId: null,
          tabsByWorktree: {},
          terminalLayoutsByTabId: {}
        }
      ]
    ])

    let resolveGetSession!: (session: WorkspaceSessionState) => void
    const getSessionMock = vi.fn(
      (_hostId: ExecutionHostId) =>
        new Promise<WorkspaceSessionState>((resolve) => {
          resolveGetSession = resolve
        })
    )
    const runtimeWriteCalls: { op: 'patch' | 'patchEntries'; payload: unknown }[] = []
    const sessionApi: SessionApi = {
      get: (hostId?: ExecutionHostId) => getSessionMock(hostId ?? LOCAL_EXECUTION_HOST_ID),
      patch: vi.fn(async (patch: WorkspaceSessionPatch, hostId?: ExecutionHostId) => {
        const key = hostId ?? LOCAL_EXECUTION_HOST_ID
        if (key === SHARED_BOT_HOST) {
          runtimeWriteCalls.push({ op: 'patch', payload: patch })
        }
        const prev = persistedByHost.get(key) ?? {
          activeRepoId: null,
          activeWorktreeId: null,
          activeTabId: null,
          tabsByWorktree: {},
          terminalLayoutsByTabId: {}
        }
        persistedByHost.set(key, { ...prev, ...patch })
      }),
      patchEntries: vi.fn(async (patch, hostId?: ExecutionHostId) => {
        const key = hostId ?? LOCAL_EXECUTION_HOST_ID
        if (key === SHARED_BOT_HOST) {
          runtimeWriteCalls.push({ op: 'patchEntries', payload: patch })
        }
        const prev = persistedByHost.get(key) ?? {
          activeRepoId: null,
          activeWorktreeId: null,
          activeTabId: null,
          tabsByWorktree: {},
          terminalLayoutsByTabId: {}
        }
        persistedByHost.set(key, { ...prev, ...applyWorkspaceSessionEntriesPatch(prev, patch) })
        return { status: 'applied' as const }
      })
    }

    // 2. Ownership starts with bot window owning folder:61e6c999 on the shared-bot host.
    const sharedBotIdentity = workspaceIdentityOf(SHARED_BOT_HOST, SHARED_BOT_FOLDER)
    let snapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-bot-1',
          claims: [
            {
              kind: 'bot',
              hostId: SHARED_BOT_HOST,
              homeWorkspaceKey: SHARED_BOT_FOLDER,
              botId: 'shared-bot-1'
            }
          ]
        }
      ],
      ownerByWorkspace: {
        [sharedBotIdentity]: 'win-bot-1'
      }
    }
    const listeners = new Set<() => void>()
    const emitSnapshot = (next: WindowOwnershipSnapshot): void => {
      snapshot = next
      for (const listener of listeners) {
        listener()
      }
    }

    const acknowledged = new AcknowledgedWorkspaceSessionEntries()
    let flushNow: () => Promise<void> = () => Promise.resolve()
    let resumeAfterHold: () => void = () => {}
    let runHydration: (apply: () => void) => void = (apply) => apply()

    const rehydrator = createWindowOwnershipMoveInRehydrator({
      store: useAppStore,
      getSession: getSessionMock,
      acknowledged,
      getSnapshot: () => snapshot,
      subscribeSnapshot: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      getWindowKey: () => MAIN_WINDOW_KEY,
      onResumeAfterHold: () => resumeAfterHold(),
      runHydration: (apply) => runHydration(apply),
      onError: (_hostId, error) => {
        throw error
      }
    })

    const unsubWrites = subscribeWorkspaceSessionHostWrites({
      store: useAppStore,
      api: sessionApi,
      acknowledged,
      debounceMs: 50,
      isWriteHeld: rehydrator.isWriteHeld,
      waitForWriteHold: rehydrator.waitForWriteHold,
      onReady: (controls) => {
        flushNow = controls.flushNow
        resumeAfterHold = controls.resumeAfterHold
        runHydration = controls.runHydration
      }
    })

    // Let initial boot write settle while bot still owns folder:61e6c999, then reset spies.
    await vi.advanceTimersByTimeAsync(100)
    runtimeWriteCalls.length = 0
    persistedByHost.set(SHARED_BOT_HOST, cleanPersistedRuntimeSession)

    // 3. Bot window closes / moves back to main: ownership returns to main.
    emitSnapshot({ claims: [], ownerByWorkspace: {} })
    expect(rehydrator.isWriteHeld()).toBe(true)
    expect(getSessionMock).toHaveBeenCalledTimes(1)
    expect(getSessionMock).toHaveBeenCalledWith(SHARED_BOT_HOST)

    // 4. While session:get is still in flight, a store tick tries to persist main's stale copy.
    useAppStore.setState({
      lastVisitedAtByWorktreeId: {
        ...useAppStore.getState().lastVisitedAtByWorktreeId,
        [SHARED_BOT_FOLDER]: 5000
      }
    })
    await vi.advanceTimersByTimeAsync(200)
    // Writes MUST be held until re-hydration settles — zero stale writes sent!
    expect(runtimeWriteCalls).toEqual([])

    // Also start an explicit flushNow() (e.g. an immediate re-pop-out quiesce); it must wait.
    let flushResolved = false
    const pendingFlush = flushNow().then(() => {
      flushResolved = true
    })
    await Promise.resolve()
    expect(flushResolved).toBe(false)
    expect(runtimeWriteCalls).toEqual([])

    // 5. session:get resolves with the bot window's clean 0-browser-tabs state.
    resolveGetSession(cleanPersistedRuntimeSession)
    await pendingFlush
    await vi.advanceTimersByTimeAsync(100)

    expect(rehydrator.isWriteHeld()).toBe(false)
    // Main's renderer store is now re-hydrated to the clean state: 3 closed browser tabs are GONE!
    const stateAfter = useAppStore.getState()
    expect(stateAfter.unifiedTabsByWorktree[SHARED_BOT_FOLDER]).toEqual([homeTab])
    expect(stateAfter.groupsByWorktree[SHARED_BOT_FOLDER]).toEqual([hydratedCleanGroup])
    expect(stateAfter.activeTabIdByWorktree[SHARED_BOT_FOLDER]).toBe(cleanTerminalTab.id)
    expect(stateAfter.browserTabsByWorktree[SHARED_BOT_FOLDER]).toBeUndefined()
    expect(stateAfter.browserPagesByWorkspace['bw-1']).toBeUndefined()
    expect(stateAfter.browserPagesByWorkspace['bw-2']).toBeUndefined()
    expect(stateAfter.browserPagesByWorkspace['bw-3']).toBeUndefined()
    expect(stateAfter.activeBrowserTabIdByWorktree[SHARED_BOT_FOLDER]).toBeUndefined()
    // Unrelated local workspace state and active selection were preserved intact.
    expect(stateAfter.activeWorktreeId).toBe(LOCAL_WS)
    expect(stateAfter.unifiedTabsByWorktree[LOCAL_WS]).toEqual([localUnifiedTab])
    expect(stateAfter.browserTabsByWorktree[LOCAL_WS]).toEqual([localBrowserTab])
    expect(stateAfter.browserPagesByWorkspace['bw-local']).toEqual([localBrowserPage])

    // 6. Trigger a subsequent write from main (including a real tab edit): the 3 closed browser tabs NEVER reappear!
    const followUpTab = makeUnifiedTab(
      'bt-fresh',
      'bw-fresh',
      SHARED_BOT_FOLDER,
      homeGroupId,
      'browser',
      'Fresh'
    )
    useAppStore.setState({
      lastVisitedAtByWorktreeId: {
        ...useAppStore.getState().lastVisitedAtByWorktreeId,
        [SHARED_BOT_FOLDER]: 6000
      },
      unifiedTabsByWorktree: {
        ...useAppStore.getState().unifiedTabsByWorktree,
        [SHARED_BOT_FOLDER]: [
          ...(useAppStore.getState().unifiedTabsByWorktree[SHARED_BOT_FOLDER] ?? []),
          followUpTab
        ]
      }
    })
    await flushNow()

    const finalPersisted = persistedByHost.get(SHARED_BOT_HOST)!
    expect(finalPersisted.unifiedTabs?.[SHARED_BOT_FOLDER]).toEqual([homeTab, followUpTab])
    expect(finalPersisted.tabGroups?.[SHARED_BOT_FOLDER]).toEqual([
      { ...hydratedCleanGroup, tabOrder: [homeTab.id, followUpTab.id] }
    ])
    expect(finalPersisted.activeTabIdByWorktree?.[SHARED_BOT_FOLDER]).toBe(cleanTerminalTab.id)
    expect(finalPersisted.browserTabsByWorktree?.[SHARED_BOT_FOLDER]).toBeUndefined()

    unsubWrites()
    rehydrator.dispose()
  })

  it('keeps current tabs for teammate-view hosts and empty-default session reads on move-in', async () => {
    const teammateWs = 'person:bot-1:home'
    const teammateHost = teammateViewHostId(teammateWs)
    const teammateGroupId = `headless-terminals:${teammateWs}`
    const teammateTab = makeUnifiedTab(
      'teammate-home',
      'teammate-session',
      teammateWs,
      teammateGroupId,
      'agent-session',
      'Teammate Home'
    )
    const teammateBrowserTab = makeBrowserTab(
      'bw-teammate',
      teammateWs,
      'https://orca.dev/teammate',
      'Teammate Doc'
    )

    const sharedGroupId = `headless-terminals:${SHARED_BOT_FOLDER}`
    const sharedTab = makeUnifiedTab(
      'shared-home',
      'shared-session',
      SHARED_BOT_FOLDER,
      sharedGroupId,
      'agent-session',
      'Shared Home'
    )
    const sharedBrowserTab = makeBrowserTab(
      'bw-shared',
      SHARED_BOT_FOLDER,
      'https://orca.dev/shared',
      'Shared Doc'
    )

    useAppStore.setState({
      workspaceSessionReady: true,
      hydrationSucceeded: true,
      unifiedTabsByWorktree: {
        [teammateWs]: [teammateTab],
        [SHARED_BOT_FOLDER]: [sharedTab]
      },
      groupsByWorktree: {
        [teammateWs]: [makeGroup(teammateGroupId, teammateWs, [teammateTab.id])],
        [SHARED_BOT_FOLDER]: [makeGroup(sharedGroupId, SHARED_BOT_FOLDER, [sharedTab.id])]
      },
      browserTabsByWorktree: {
        [teammateWs]: [teammateBrowserTab],
        [SHARED_BOT_FOLDER]: [sharedBrowserTab]
      }
    })

    const teammateIdentity = workspaceIdentityOf(teammateHost, teammateWs)
    const sharedIdentity = workspaceIdentityOf(SHARED_BOT_HOST, SHARED_BOT_FOLDER)
    let snapshot: WindowOwnershipSnapshot = {
      claims: [],
      ownerByWorkspace: {
        [teammateIdentity]: 'win-bot-1',
        [sharedIdentity]: 'win-bot-1'
      }
    }
    const listeners = new Set<() => void>()
    const emitSnapshot = (next: WindowOwnershipSnapshot): void => {
      snapshot = next
      for (const listener of listeners) {
        listener()
      }
    }

    const getSessionMock = vi.fn(async () => getDefaultWorkspaceSession())
    const acknowledged = new AcknowledgedWorkspaceSessionEntries()
    const rehydrator = createWindowOwnershipMoveInRehydrator({
      store: useAppStore,
      getSession: getSessionMock,
      acknowledged,
      getSnapshot: () => snapshot,
      subscribeSnapshot: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      getWindowKey: () => MAIN_WINDOW_KEY,
      onResumeAfterHold: () => {},
      runHydration: (apply) => apply()
    })

    // 1. Teammate-view host moves back: skipped completely (no session:get, tabs preserved).
    emitSnapshot({
      claims: [],
      ownerByWorkspace: { [sharedIdentity]: 'win-bot-1' }
    })
    expect(getSessionMock).not.toHaveBeenCalled()
    expect(rehydrator.isWriteHeld()).toBe(false)
    expect(useAppStore.getState().unifiedTabsByWorktree[teammateWs]).toEqual([teammateTab])
    expect(useAppStore.getState().browserTabsByWorktree[teammateWs]).toEqual([teammateBrowserTab])

    // 2. Writable runtime host moves back, but session:get returns empty-default: tabs preserved!
    emitSnapshot({ claims: [], ownerByWorkspace: {} })
    await rehydrator.waitForWriteHold()
    expect(getSessionMock).toHaveBeenCalledTimes(1)
    expect(getSessionMock).toHaveBeenCalledWith(SHARED_BOT_HOST)
    expect(rehydrator.isWriteHeld()).toBe(false)
    expect(useAppStore.getState().unifiedTabsByWorktree[SHARED_BOT_FOLDER]).toEqual([sharedTab])
    expect(useAppStore.getState().browserTabsByWorktree[SHARED_BOT_FOLDER]).toEqual([
      sharedBrowserTab
    ])

    rehydrator.dispose()
  })

  it('retries failed session:get with backoff, succeeds on transient failure, and releases main barrier + resumes writes when retries exhaust', async () => {
    const homeGroupId = `headless-terminals:${SHARED_BOT_FOLDER}`
    const homeTab = makeUnifiedTab(
      'structured-agent-session-home',
      'home-session',
      SHARED_BOT_FOLDER,
      homeGroupId,
      'agent-session',
      'Home'
    )
    const staleBrowserTab = makeUnifiedTab(
      'bt-stale',
      'bw-stale',
      SHARED_BOT_FOLDER,
      homeGroupId,
      'browser',
      'Stale'
    )
    const cleanSession: WorkspaceSessionState = {
      activeRepoId: null,
      activeWorktreeId: null,
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      unifiedTabs: { [SHARED_BOT_FOLDER]: [homeTab] },
      tabGroups: { [SHARED_BOT_FOLDER]: [makeGroup(homeGroupId, SHARED_BOT_FOLDER, [homeTab.id])] },
      activeGroupIdByWorktree: { [SHARED_BOT_FOLDER]: homeGroupId }
    }

    useAppStore.setState({
      workspaceSessionReady: true,
      hydrationSucceeded: true,
      unifiedTabsByWorktree: { [SHARED_BOT_FOLDER]: [homeTab, staleBrowserTab] },
      groupsByWorktree: {
        [SHARED_BOT_FOLDER]: [
          makeGroup(homeGroupId, SHARED_BOT_FOLDER, [homeTab.id, staleBrowserTab.id])
        ]
      }
    })

    const sharedIdentity = workspaceIdentityOf(SHARED_BOT_HOST, SHARED_BOT_FOLDER)
    let snapshot: WindowOwnershipSnapshot = {
      claims: [],
      ownerByWorkspace: { [sharedIdentity]: 'win-bot-1' }
    }
    const listeners = new Set<() => void>()
    const emitSnapshot = (next: WindowOwnershipSnapshot): void => {
      snapshot = next
      for (const listener of listeners) {
        listener()
      }
    }

    // Sub-case A: transient failure (fails twice, succeeds on 3rd attempt after backoff).
    let attempts = 0
    const transientGet = vi.fn(async () => {
      attempts += 1
      if (attempts < 3) {
        throw new Error(`transient-${attempts}`)
      }
      return cleanSession
    })
    const releaseBarrierMock = vi.fn(async () => {})
    const onErrorMock = vi.fn()
    const onResumeMock = vi.fn()
    const rehydratorA = createWindowOwnershipMoveInRehydrator({
      store: useAppStore,
      getSession: transientGet,
      releaseRehydrationBarrier: releaseBarrierMock,
      acknowledged: new AcknowledgedWorkspaceSessionEntries(),
      getSnapshot: () => snapshot,
      subscribeSnapshot: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      getWindowKey: () => MAIN_WINDOW_KEY,
      retryDelaysMs: [50, 150],
      onResumeAfterHold: onResumeMock,
      runHydration: (apply) => apply(),
      onError: onErrorMock
    })

    emitSnapshot({ claims: [], ownerByWorkspace: {} })
    expect(rehydratorA.isWriteHeld()).toBe(true)
    await vi.advanceTimersByTimeAsync(50)
    expect(rehydratorA.isWriteHeld()).toBe(true)
    await vi.advanceTimersByTimeAsync(150)
    await rehydratorA.waitForWriteHold()

    expect(transientGet).toHaveBeenCalledTimes(3)
    expect(rehydratorA.isWriteHeld()).toBe(false)
    expect(releaseBarrierMock).not.toHaveBeenCalled()
    expect(onErrorMock).not.toHaveBeenCalled()
    expect(onResumeMock).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().unifiedTabsByWorktree[SHARED_BOT_FOLDER]).toEqual([homeTab])
    rehydratorA.dispose()

    // Sub-case B: permanent failure exhausts retries, logs error, releases main barrier, and unblocks writes.
    snapshot = { claims: [], ownerByWorkspace: { [sharedIdentity]: 'win-bot-2' } }
    const permanentGet = vi.fn(async () => {
      throw new Error('disk-unreadable')
    })
    const onResumeB = vi.fn()
    const rehydratorB = createWindowOwnershipMoveInRehydrator({
      store: useAppStore,
      getSession: permanentGet,
      releaseRehydrationBarrier: releaseBarrierMock,
      acknowledged: new AcknowledgedWorkspaceSessionEntries(),
      getSnapshot: () => snapshot,
      subscribeSnapshot: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      getWindowKey: () => MAIN_WINDOW_KEY,
      retryDelaysMs: [50, 150],
      onResumeAfterHold: onResumeB,
      runHydration: (apply) => apply(),
      onError: onErrorMock
    })

    emitSnapshot({ claims: [], ownerByWorkspace: {} })
    expect(rehydratorB.isWriteHeld()).toBe(true)
    await vi.advanceTimersByTimeAsync(250)
    await rehydratorB.waitForWriteHold()

    expect(permanentGet).toHaveBeenCalledTimes(3)
    expect(rehydratorB.isWriteHeld()).toBe(false)
    expect(onErrorMock).toHaveBeenCalledTimes(1)
    expect(releaseBarrierMock).toHaveBeenCalledTimes(1)
    expect(releaseBarrierMock).toHaveBeenCalledWith(SHARED_BOT_HOST)
    expect(onResumeB).toHaveBeenCalledTimes(1)
    rehydratorB.dispose()
  })
})
