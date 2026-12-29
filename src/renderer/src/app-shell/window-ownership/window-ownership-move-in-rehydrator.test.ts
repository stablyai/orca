import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { AppState } from '@/store/types'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeTabGroup, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { createWindowOwnershipMoveInRehydrator } from './window-ownership-move-in-rehydrator'

const WS_KEY = 'repo-002::/work/repo-002/feat-0001'
const WS_IDENTITY = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS_KEY)

function makeFakeStore() {
  const state = {
    workspaceSessionReady: true,
    activeWorktreeId: null,
    tabsByWorktree: {},
    groupsByWorktree: {},
    unifiedTabsByWorktree: {},
    ptyIdsByTabId: {},
    terminalLayoutsByTabId: {},
    localOnlyScrollbackByTabId: {},
    browserPagesByWorkspace: {},
    markdownFrontmatterVisible: {},
    lastVisitedAtByWorktreeId: {},
    hydrateWorkspaceSession: vi.fn(),
    hydrateEditorSession: vi.fn(),
    hydrateTabsSession: vi.fn(),
    hydrateBrowserSession: vi.fn(),
    setTabLocalOnlyScrollback: vi.fn(),
    setTabLayout: vi.fn()
  }
  return {
    state,
    store: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the AppState fields touched by move-in rehydration.
      getState: () => state as unknown as AppState,
      setState: vi.fn(),
      subscribe: () => () => {}
    }
  }
}

function makeNonEmptySession(): WorkspaceSessionState {
  return {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [WS_KEY]: [
        {
          id: 'tab-f1',
          ptyId: null,
          worktreeId: WS_KEY,
          title: 'Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 100
        }
      ]
    },
    localOnlyScrollbackByTabId: { 'tab-f1': { 'leaf-1': 'parked output' } }
  }
}

describe('createWindowOwnershipMoveInRehydrator failure bounds and confirmation', () => {
  it('bounds an unsettled getSession with requestTimeoutMs and falls back safely without confirming hydration', async () => {
    let snapshot: WindowOwnershipSnapshot = {
      claims: [],
      ownerByWorkspace: { [WS_IDENTITY]: MAIN_WINDOW_KEY }
    }
    const listeners = new Set<() => void>()
    const { store } = makeFakeStore()
    const onError = vi.fn()
    const onResumeAfterHold = vi.fn()
    const confirmRehydration = vi.fn(async () => {})
    const releaseRehydrationBarrier = vi.fn(async () => {})

    const rehydrator = createWindowOwnershipMoveInRehydrator({
      store,
      getSession: () => new Promise<WorkspaceSessionState>(() => {}),
      confirmRehydration,
      releaseRehydrationBarrier,
      acknowledged: { forget: vi.fn() },
      getSnapshot: () => snapshot,
      subscribeSnapshot: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      getWindowKey: () => 'win-project',
      retryDelaysMs: [5],
      requestTimeoutMs: 25,
      onResumeAfterHold,
      runHydration: (apply) => apply(),
      onError
    })

    snapshot = {
      claims: [],
      ownerByWorkspace: { [WS_IDENTITY]: 'win-project' }
    }
    for (const listener of listeners) {
      listener()
    }
    expect(rehydrator.isWriteHeld()).toBe(true)

    await rehydrator.waitForWriteHold()

    expect(rehydrator.isWriteHeld()).toBe(false)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(confirmRehydration).not.toHaveBeenCalled()
    expect(releaseRehydrationBarrier).toHaveBeenCalledWith(LOCAL_EXECUTION_HOST_ID)
    expect(onResumeAfterHold).toHaveBeenCalledTimes(1)
    rehydrator.dispose()
  })

  it('never confirms hydration when apply throws, and confirms only after apply succeeds', async () => {
    let snapshot: WindowOwnershipSnapshot = {
      claims: [],
      ownerByWorkspace: { [WS_IDENTITY]: MAIN_WINDOW_KEY }
    }
    const listeners = new Set<() => void>()
    const { state, store } = makeFakeStore()
    const events: string[] = []

    // 1. Failing apply path: getSession succeeds, hydration throws -> never confirms, releases write hold.
    state.hydrateWorkspaceSession.mockImplementation(() => {
      events.push('hydrate-throw')
      throw new Error('hydrate boom')
    })
    const confirmFail = vi.fn(async () => {
      events.push('confirm-fail')
    })
    const releaseFail = vi.fn(async () => {
      events.push('release-fail')
    })
    const getSessionFail = vi.fn(async () => makeNonEmptySession())

    const rehydratorFail = createWindowOwnershipMoveInRehydrator({
      store,
      getSession: getSessionFail,
      confirmRehydration: confirmFail,
      releaseRehydrationBarrier: releaseFail,
      acknowledged: { forget: vi.fn() },
      getSnapshot: () => snapshot,
      subscribeSnapshot: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      getWindowKey: () => 'win-project',
      retryDelaysMs: [5],
      requestTimeoutMs: 500,
      onResumeAfterHold: vi.fn(),
      runHydration: (apply) => apply(),
      onError: vi.fn()
    })

    snapshot = { claims: [], ownerByWorkspace: { [WS_IDENTITY]: 'win-project' } }
    for (const listener of listeners) {
      listener()
    }
    await rehydratorFail.waitForWriteHold()

    expect(getSessionFail).toHaveBeenCalledWith(LOCAL_EXECUTION_HOST_ID, {
      workspaceKeys: [WS_KEY],
      deferHydrationConfirm: true
    })
    expect(confirmFail).not.toHaveBeenCalled()
    expect(releaseFail).toHaveBeenCalledWith(LOCAL_EXECUTION_HOST_ID)
    rehydratorFail.dispose()

    // 2. Happy path: confirmRehydration runs strictly after hydration apply completes.
    events.length = 0
    snapshot = { claims: [], ownerByWorkspace: { [WS_IDENTITY]: MAIN_WINDOW_KEY } }
    state.hydrateWorkspaceSession.mockImplementation(() => {
      events.push('hydrate-ok')
    })
    const confirmOk = vi.fn(async () => {
      events.push('confirm-ok')
    })
    const rehydratorOk = createWindowOwnershipMoveInRehydrator({
      store,
      getSession: vi.fn(async () => makeNonEmptySession()),
      confirmRehydration: confirmOk,
      releaseRehydrationBarrier: vi.fn(async () => {}),
      acknowledged: { forget: vi.fn() },
      getSnapshot: () => snapshot,
      subscribeSnapshot: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      getWindowKey: () => 'win-project',
      retryDelaysMs: [5],
      requestTimeoutMs: 500,
      onResumeAfterHold: vi.fn(),
      runHydration: (apply) => apply()
    })

    snapshot = { claims: [], ownerByWorkspace: { [WS_IDENTITY]: 'win-project' } }
    for (const listener of listeners) {
      listener()
    }
    await rehydratorOk.waitForWriteHold()

    expect(confirmOk).toHaveBeenCalledWith(LOCAL_EXECUTION_HOST_ID, [WS_KEY])
    expect(events).toEqual(['hydrate-ok', 'confirm-ok'])
    rehydratorOk.dispose()
  })

  it('keeps a diff tab and unsaved text that main drew before the saved session arrived', async () => {
    const store = createTestStore()
    const session = Promise.withResolvers<WorkspaceSessionState>()
    let snapshot: WindowOwnershipSnapshot = {
      claims: [],
      ownerByWorkspace: { [WS_IDENTITY]: 'win-project' }
    }
    let moveIn = (): void => {}
    store.setState({
      workspaceSessionReady: true,
      worktreesByRepo: {
        'repo-002': [makeWorktree({ id: WS_KEY, repoId: 'repo-002', path: '/w', hostId: 'local' })]
      }
    })
    const rehydrator = createWindowOwnershipMoveInRehydrator({
      store,
      getSession: () => session.promise,
      confirmRehydration: async () => {},
      acknowledged: { forget: vi.fn() },
      getSnapshot: () => snapshot,
      subscribeSnapshot: (listener) => {
        moveIn = listener
        return () => {}
      },
      getWindowKey: () => MAIN_WINDOW_KEY,
      onResumeAfterHold: () => {},
      runHydration: (apply) => apply()
    })
    snapshot = { claims: [], ownerByWorkspace: { [WS_IDENTITY]: MAIN_WINDOW_KEY } }
    moveIn()

    const saved = makeNonEmptySession()
    const file = (mode: 'diff' | 'edit') => ({
      id: `/${mode}.ts`,
      filePath: `/${mode}.ts`,
      relativePath: `${mode}.ts`,
      worktreeId: WS_KEY,
      language: 'typescript',
      isDirty: mode === 'edit',
      mode
    })
    const tab = (id: string, contentType: 'terminal' | 'diff' | 'editor') =>
      makeUnifiedTab({ id, entityId: id, contentType, worktreeId: WS_KEY, groupId: 'group' })
    const tabs = [tab('tab-f1', 'terminal'), tab('/diff.ts', 'diff'), tab('/edit.ts', 'editor')]
    store.setState({
      tabsByWorktree: saved.tabsByWorktree,
      unifiedTabsByWorktree: { [WS_KEY]: tabs },
      groupsByWorktree: {
        [WS_KEY]: [
          makeTabGroup({
            id: 'group',
            worktreeId: WS_KEY,
            activeTabId: '/diff.ts',
            tabOrder: ['tab-f1', '/diff.ts', '/edit.ts']
          })
        ]
      },
      activeGroupIdByWorktree: { [WS_KEY]: 'group' },
      openFiles: [file('diff'), file('edit')],
      editorDrafts: { '/edit.ts': 'typed' }
    })
    session.resolve({
      ...saved,
      unifiedTabs: { [WS_KEY]: tabs.filter(({ id }) => id !== '/diff.ts') },
      openFilesByWorktree: {
        [WS_KEY]: [
          {
            filePath: '/edit.ts',
            relativePath: 'edit.ts',
            worktreeId: WS_KEY,
            language: 'typescript',
            dirtyDraftContent: 'typed'
          }
        ]
      },
      tabGroups: {
        [WS_KEY]: [
          {
            id: 'group',
            worktreeId: WS_KEY,
            activeTabId: 'tab-f1',
            tabOrder: ['tab-f1', '/edit.ts']
          }
        ]
      }
    })
    await rehydrator.waitForWriteHold()
    rehydrator.dispose()

    const state = store.getState()
    expect(state.groupsByWorktree[WS_KEY]).toEqual([
      expect.objectContaining({
        activeTabId: '/diff.ts',
        tabOrder: ['tab-f1', '/diff.ts', '/edit.ts']
      })
    ])
    expect(state.openFiles.map(({ id }) => id)).toEqual(['/diff.ts', '/edit.ts'])
    expect(state.editorDrafts).toEqual({ '/edit.ts': 'typed' })
    expect(state.localOnlyScrollbackByTabId).toEqual({ 'tab-f1': { 'leaf-1': 'parked output' } })
  })

  it('passes applied workspace keys (not whole partition) when confirming a runtime partition move-in', async () => {
    const runtimeHost = toRuntimeExecutionHostId('env-1')
    const wsB = 'repo-rt::/remote/ws-b'
    const wsBIdentity = workspaceIdentityOf(runtimeHost, wsB)
    let snapshot: WindowOwnershipSnapshot = {
      claims: [],
      ownerByWorkspace: { [wsBIdentity]: 'win-other' }
    }
    const listeners = new Set<() => void>()
    const { store } = makeFakeStore()
    const confirmRehydration = vi.fn(async () => {})
    const getSession = vi.fn(async () => ({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        [wsB]: [
          {
            id: 'tab-b',
            ptyId: null,
            worktreeId: wsB,
            title: 'Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 100
          }
        ]
      }
    }))

    const rehydrator = createWindowOwnershipMoveInRehydrator({
      store,
      getSession,
      confirmRehydration,
      releaseRehydrationBarrier: vi.fn(async () => {}),
      acknowledged: { forget: vi.fn() },
      getSnapshot: () => snapshot,
      subscribeSnapshot: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      getWindowKey: () => MAIN_WINDOW_KEY,
      retryDelaysMs: [5],
      requestTimeoutMs: 500,
      onResumeAfterHold: vi.fn(),
      runHydration: (apply) => apply()
    })

    snapshot = { claims: [], ownerByWorkspace: { [wsBIdentity]: MAIN_WINDOW_KEY } }
    for (const listener of listeners) {
      listener()
    }
    await rehydrator.waitForWriteHold()

    expect(getSession).toHaveBeenCalledWith(runtimeHost, { deferHydrationConfirm: true })
    expect(confirmRehydration).toHaveBeenCalledWith(runtimeHost, [wsB])
    rehydrator.dispose()
  })
})
