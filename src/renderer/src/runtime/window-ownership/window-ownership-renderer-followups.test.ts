// Renderer tests for O1 follow-ups: R1 post-reply release hold drain + workspace clear, F7 guard bypass, F8 created-elsewhere.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import {
  abortOwnershipReleaseHold,
  beginOwnershipReleaseHold,
  captureOwnershipHeldInput,
  clearOwnershipReleaseHoldForPty,
  clearOwnershipReleaseHoldsForWorkspaces,
  setOwnershipReleasePostReplyDrain,
  takeOwnershipHeldInput
} from './pty-ownership-release-hold'
import {
  isCreatedWorkspaceOwnedElsewhere,
  setWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  framesDrawWorkspace,
  onWorkspaceStartsDrawing,
  resetOwnershipArrivedWorkspacesForTests
} from '@/runtime/workspace-layout/frames/workspace-layout-frame-drawn-workspaces'
import { openWorkspaceLayoutFrameSync } from '@/runtime/workspace-layout/frames/workspace-layout-frame-sync'
import { selectIsSleepingWorktree } from '@/components/sidebar/workspace-actions/sleep/use-worktree-sleep-state'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { createSetActiveWorktree } from '@/store/slices/worktrees/session/set-active-worktree'
import { createSetActiveFolderWorkspace } from '@/store/slices/worktrees/session/set-active-folder-workspace'
import {
  canGoBackWorktreeHistory,
  canGoForwardWorktreeHistory
} from '@/store/slices/ui/workspace-navigation-history'
import { computeUnmountedSidebarRows } from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { useAppStore } from '@/store/index'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'

type TestWindow = {
  api?: {
    ownership?: {
      windowKey: string
      windowKind?: 'main' | 'workspace' | 'project' | 'tab'
      select: ReturnType<typeof vi.fn>
    }
    runtime?: {
      subscribe: () => Promise<{ unsubscribe: () => void }>
    }
  }
}

describe('O1 renderer follow-ups: release hold drain (REVIEW-55819 R1)', () => {
  afterEach(() => {
    setOwnershipReleasePostReplyDrain(null)
    abortOwnershipReleaseHold('tx-1', () => {})
    abortOwnershipReleaseHold('tx-2', () => {})
  })

  it('R1a. drains keys typed after ownership:released when pty:detached clears the hold', () => {
    const drained: { transferId: string; heldInput: Record<string, string> }[] = []
    setOwnershipReleasePostReplyDrain((transferId, heldInput) => {
      drained.push({ transferId, heldInput })
    })

    beginOwnershipReleaseHold('tx-1', ['pty-1'], new Map([['pty-1', 'repo::/ws1']]))
    expect(captureOwnershipHeldInput('pty-1', 'before-reply')).toBe(true)
    expect(takeOwnershipHeldInput('tx-1')).toEqual({ 'pty-1': 'before-reply' })

    // Keys typed between ownership:released and pty:detached are captured and drained on detach.
    expect(captureOwnershipHeldInput('pty-1', 'after-reply')).toBe(true)
    clearOwnershipReleaseHoldForPty('pty-1', { drainRemaining: true })
    expect(drained).toEqual([{ transferId: 'tx-1', heldInput: { 'pty-1': 'after-reply' } }])

    // Hold is now cleared and subsequent detach/cleanup is a no-op (never double-delivered).
    expect(captureOwnershipHeldInput('pty-1', 'later')).toBe(false)
    clearOwnershipReleaseHoldForPty('pty-1', { drainRemaining: true })
    expect(drained).toHaveLength(1)
  })

  it('R1b. clears and drains holds by workspace without consulting the renderer tab store', () => {
    const drained: { transferId: string; heldInput: Record<string, string> }[] = []
    setOwnershipReleasePostReplyDrain((transferId, heldInput) => {
      drained.push({ transferId, heldInput })
    })

    beginOwnershipReleaseHold(
      'tx-2',
      ['pty-1', 'pty-2'],
      new Map([
        ['pty-1', 'repo::/ws1'],
        ['pty-2', 'repo::/ws2']
      ])
    )
    expect(takeOwnershipHeldInput('tx-2')).toEqual({})
    expect(captureOwnershipHeldInput('pty-1', 'post-reply-ws1')).toBe(true)
    expect(captureOwnershipHeldInput('pty-2', 'still-held-ws2')).toBe(true)

    // Clearing only ws1 drains ws1's held keys and leaves ws2's hold intact.
    clearOwnershipReleaseHoldsForWorkspaces(new Set(['repo::/ws1']), { drainRemaining: true })
    expect(drained).toEqual([{ transferId: 'tx-2', heldInput: { 'pty-1': 'post-reply-ws1' } }])
    expect(captureOwnershipHeldInput('pty-1', 'x')).toBe(false)
    expect(captureOwnershipHeldInput('pty-2', '-more')).toBe(true)
  })
})

describe('O1 renderer follow-ups: guard bypass and created-elsewhere (REVIEW-55791 F7, F8)', () => {
  const originalWindow = globalThis.window

  beforeEach(() => {
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  })

  afterEach(() => {
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true
    })
  })

  function installFakeWindow(
    windowKey: string,
    windowKind?: 'main' | 'workspace' | 'project' | 'tab'
  ) {
    const select = vi.fn(async () => ({ ok: true }))
    const fakeWindow: TestWindow = {
      api: {
        ownership: { windowKey, ...(windowKind ? { windowKind } : {}), select }
      }
    }
    Object.defineProperty(globalThis, 'window', {
      value: fakeWindow,
      configurable: true,
      writable: true
    })
    return { select, fakeWindow }
  }

  it('F7. main-routed activations (fromOwnerRouting) skip the renderer ownership guard on a stale snapshot', () => {
    // Secondary window at boot before ownership.get() resolves has an empty snapshot.
    const { select } = installFakeWindow('win-2')
    const folderId = 'folder-1'
    const folderKey = folderWorkspaceKey(folderId)
    let state: Record<string, unknown> = {
      activeRepoId: null,
      activeWorktreeId: null,
      activeWorkspaceKey: null,
      activeWorkspaceExecutionHostId: null,
      activePendingCreationId: null,
      activeFileId: null,
      activeBrowserTabId: null,
      activeTabType: 'terminal',
      activeTabTypeByWorktree: {},
      activeTabId: null,
      rightSidebarExplorerView: 'files',
      everActivatedWorktreeIds: new Set<string>(),
      tabsByWorktree: {},
      ptyIdsByTabId: {},
      openFiles: [],
      browserTabsByWorktree: {},
      unifiedTabsByWorktree: {},
      groupsByWorktree: {},
      layoutByWorktree: {},
      activeGroupIdByWorktree: {},
      activeFileIdByWorktree: {},
      activeBrowserTabIdByWorktree: {},
      activeTabIdByWorktree: {},
      repos: [],
      worktreesByRepo: {
        'repo-a': [{ id: 'repo-a::/ws2', repoId: 'repo-a', hostId: LOCAL_EXECUTION_HOST_ID }]
      },
      detectedWorktreesByRepo: {},
      folderWorkspaces: [{ id: folderId, executionHostId: LOCAL_EXECUTION_HOST_ID }],
      projectGroups: [],
      refreshGitHubForWorktreeIfStale: () => {}
    }
    const set: Parameters<typeof createSetActiveWorktree>[0] = (updater) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake store state for activation guard unit test.
      const patch = typeof updater === 'function' ? updater(state as never) : updater
      if (patch && typeof patch === 'object' && patch !== state) {
        Object.assign(state, patch)
      }
    }
    const get: Parameters<typeof createSetActiveWorktree>[1] = () => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake store state for activation guard unit test.
      return state as never
    }

    const setActiveWorktree = createSetActiveWorktree(set, get)
    const setActiveFolderWorkspace = createSetActiveFolderWorkspace(set, get)

    // Without fromOwnerRouting, stale snapshot routes to ownership.select and refuses local activation.
    expect(setActiveWorktree('repo-a::/ws2', LOCAL_EXECUTION_HOST_ID)).toBe(false)
    expect(select).toHaveBeenCalledTimes(1)
    expect(state.activeWorktreeId).toBeNull()

    // With fromOwnerRouting: true (main already routed ui:activateWorktree), activates locally without bouncing.
    select.mockClear()
    expect(
      setActiveWorktree('repo-a::/ws2', LOCAL_EXECUTION_HOST_ID, { fromOwnerRouting: true })
    ).toBe(true)
    expect(select).not.toHaveBeenCalled()
    expect(state.activeWorktreeId).toBe('repo-a::/ws2')

    // Folder workspace activation with fromOwnerRouting: true also skips bouncing.
    expect(
      setActiveFolderWorkspace(folderId, LOCAL_EXECUTION_HOST_ID, { fromOwnerRouting: true })
    ).toBe(true)
    expect(select).not.toHaveBeenCalled()
    expect(state.activeWorkspaceKey).toBe(folderKey)
  })

  it('F8. identifies workspaces created for another owner window so creator skips local activation', () => {
    installFakeWindow(MAIN_WINDOW_KEY)
    expect(isCreatedWorkspaceOwnedElsewhere('win-project')).toBe(true)
    expect(isCreatedWorkspaceOwnedElsewhere(MAIN_WINDOW_KEY)).toBe(false)
    expect(isCreatedWorkspaceOwnedElsewhere(undefined)).toBe(false)

    installFakeWindow('win-project')
    expect(isCreatedWorkspaceOwnedElsewhere('win-project')).toBe(false)
    expect(isCreatedWorkspaceOwnedElsewhere(MAIN_WINDOW_KEY)).toBe(true)
    // Verify identity helper remains consistent with local host.
    expect(workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-a::/ws1')).toBe('local|repo-a::/ws1')
  })

  it('LOW 11: history selectors evaluate purely against the passed ownership snapshot', () => {
    installFakeWindow(MAIN_WINDOW_KEY)
    // Module snapshot still says main owns everything.
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })

    const ws1 = 'repo-a::/ws1'
    const ws2 = 'repo-a::/ws2'
    const ws3 = 'repo-a::/ws3'
    const makeWt = (id: string): Worktree => ({
      id,
      repoId: 'repo-a',
      hostId: LOCAL_EXECUTION_HOST_ID,
      path: `/p/${id}`,
      head: 'abc',
      branch: 'refs/heads/main',
      isBare: false,
      isMainWorktree: false,
      displayName: id,
      comment: '',
      linkedIssue: null,
      linkedLinearIssue: null,
      linkedPR: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal history slice fixture for pure selector unit test.
    const fakeHistoryState = {
      worktreeNavHistory: [ws1, ws2, ws3],
      worktreeNavHistoryIndex: 1,
      folderWorkspaces: [],
      worktreesByRepo: { 'repo-a': [makeWt(ws1), makeWt(ws2), makeWt(ws3)] }
    } as never

    // With explicit snapshot moving ws1 and ws3 to another window, pure selectors immediately return false.
    const movedSnapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-2',
          windowNumber: 2,
          claims: [{ kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: ws1 }]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, ws1)]: 'win-2',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, ws3)]: 'win-2'
      }
    }
    expect(canGoBackWorktreeHistory(fakeHistoryState, movedSnapshot)).toBe(false)
    expect(canGoForwardWorktreeHistory(fakeHistoryState, movedSnapshot)).toBe(false)
  })

  it('REVIEW-56155: computeUnmountedSidebarRows in a project window applies U3 project scope and ignores main repo filters', () => {
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          ownership: {
            windowKey: 'win-proj-a',
            windowKind: 'project',
            select: vi.fn(async () => ({ ok: true }))
          }
        }
      },
      configurable: true,
      writable: true
    })

    const repoA: Repo = {
      id: 'repo-a',
      path: '/repos/a',
      displayName: 'Alpha',
      badgeColor: '#3b82f6',
      addedAt: 1
    }
    const repoB: Repo = {
      id: 'repo-b',
      path: '/repos/b',
      displayName: 'Beta',
      badgeColor: '#10b981',
      addedAt: 2
    }
    const mk = (id: string, repoId: string): Worktree => ({
      id,
      repoId,
      hostId: LOCAL_EXECUTION_HOST_ID,
      path: `/wt/${id}`,
      head: 'abc',
      branch: `refs/heads/${id}`,
      isBare: false,
      isMainWorktree: false,
      displayName: id,
      comment: '',
      linkedIssue: null,
      linkedLinearIssue: null,
      linkedPR: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 100
    })
    const wtA1 = mk('repo-a::wt1', 'repo-a')
    const wtB1 = mk('repo-b::wt1', 'repo-b')

    const prevState = useAppStore.getState()
    useAppStore.setState({
      repos: [repoA, repoB],
      worktreesByRepo: { 'repo-a': [wtA1], 'repo-b': [wtB1] },
      folderWorkspaces: [
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal folder workspace fixture for unmounted project scope test.
        {
          id: 'folder-1',
          name: 'Scratch',
          path: '/tmp/scratch',
          addedAt: 1
        } as never
      ],
      groupBy: 'repo',
      sortBy: 'name',
      // Main has repo-b filtered; project window for repo-a must ignore main's repo filter.
      filterRepoIds: ['repo-b'],
      collapsedGroups: new Set(['repo:repo-a'])
    })

    try {
      // Pending scope (claim not yet in snapshot) yields no unmounted rows.
      setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
      expect(computeUnmountedSidebarRows()).toEqual([])

      // Once project claim is present, only repo-a's rows appear (no repo-b, no folder workspaces, no repo headers).
      setWindowOwnershipSnapshot({
        claims: [
          {
            windowKey: 'win-proj-a',
            windowNumber: 2,
            claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-a' }]
          }
        ],
        ownerByWorkspace: {
          [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wtA1.id)]: 'win-proj-a'
        }
      })
      const rows = computeUnmountedSidebarRows()
      expect(rows.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual([wtA1.id])
      expect(rows.some((r) => r.type === 'folder-workspace')).toBe(false)
      expect(rows.some((r) => r.type === 'header' && r.repo?.id === 'repo-a')).toBe(true)
    } finally {
      useAppStore.setState({
        repos: prevState.repos,
        worktreesByRepo: prevState.worktreesByRepo,
        folderWorkspaces: prevState.folderWorkspaces,
        groupBy: prevState.groupBy,
        sortBy: prevState.sortBy,
        filterRepoIds: prevState.filterRepoIds,
        collapsedGroups: prevState.collapsedGroups
      })
    }
  })

  it('T3: tab window activates its claimed split workspace locally and marks it drawn before tabs hydrate', () => {
    const { select } = installFakeWindow('tab-win-1', 'tab')
    const wsKey = 'repo-a::/ws-split'
    setWindowOwnershipSnapshot({
      claims: [
        {
          windowKey: 'tab-win-1',
          windowNumber: 2,
          claims: [
            {
              kind: 'group',
              hostId: LOCAL_EXECUTION_HOST_ID,
              workspaceKey: wsKey,
              groupId: 'grp-pop',
              returnTo: { groupId: 'grp-main', beforeTabId: null }
            }
          ]
        }
      ],
      ownerByWorkspace: {},
      splitByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wsKey)]: [
          { windowKey: 'tab-win-1', tabIds: ['tab-pop'] }
        ]
      }
    })

    const state: Record<string, unknown> = {
      activeRepoId: null,
      activeWorktreeId: null,
      activeWorkspaceKey: null,
      activeWorkspaceExecutionHostId: null,
      activePendingCreationId: null,
      activeFileId: null,
      activeBrowserTabId: null,
      activeTabType: 'terminal',
      activeTabTypeByWorktree: {},
      activeTabId: null,
      rightSidebarExplorerView: 'files',
      everActivatedWorktreeIds: new Set<string>(),
      tabsByWorktree: {},
      ptyIdsByTabId: {},
      openFiles: [],
      browserTabsByWorktree: {},
      unifiedTabsByWorktree: {},
      groupsByWorktree: {},
      layoutByWorktree: {},
      activeGroupIdByWorktree: {},
      activeFileIdByWorktree: {},
      activeBrowserTabIdByWorktree: {},
      activeTabIdByWorktree: {},
      repos: [],
      worktreesByRepo: {
        'repo-a': [{ id: wsKey, repoId: 'repo-a', hostId: LOCAL_EXECUTION_HOST_ID }]
      },
      detectedWorktreesByRepo: {},
      folderWorkspaces: [],
      projectGroups: [],
      refreshGitHubForWorktreeIfStale: () => {}
    }
    const set: Parameters<typeof createSetActiveWorktree>[0] = (updater) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake store state for tab-window activation invariant.
      const patch = typeof updater === 'function' ? updater(state as never) : updater
      if (patch && typeof patch === 'object' && patch !== state) {
        Object.assign(state, patch)
      }
    }
    const get: Parameters<typeof createSetActiveWorktree>[1] = () => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake store state for tab-window activation invariant.
      return state as never
    }

    const setActiveWorktree = createSetActiveWorktree(set, get)
    expect(setActiveWorktree(wsKey, LOCAL_EXECUTION_HOST_ID)).toBe(true)
    expect(select).not.toHaveBeenCalled()
    expect(state.activeWorktreeId).toBe(wsKey)

    // Even before projected tabs arrive, the active workspace is eligible to receive layout frames,
    // and onWorkspaceStartsDrawing triggers when a tab window activates its claimed workspace.
    const prevActive = useAppStore.getState().activeWorktreeId
    useAppStore.setState({ activeWorktreeId: null })
    let drawnCalls = 0
    const stop = onWorkspaceStartsDrawing(
      useAppStore,
      framesDrawWorkspace,
      () => [wsKey],
      () => {
        drawnCalls += 1
      }
    )
    try {
      useAppStore.setState({ activeWorktreeId: wsKey })
      expect(framesDrawWorkspace(useAppStore.getState())(wsKey)).toBe(true)
      expect(drawnCalls).toBe(1)
    } finally {
      stop()
      useAppStore.setState({ activeWorktreeId: prevActive })
    }
  })

  it('flushes a returning bot home layout frame immediately on ownership return in both frame/snapshot orders without clicking', async () => {
    resetOwnershipArrivedWorkspacesForTests()
    const botHomeKey = folderWorkspaceKey('fw-bot-return')
    const botHomeId = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, botHomeKey)
    const otherActiveKey = folderWorkspaceKey('fw-other-bot')
    const chatId = 'chat-return-1'
    const homeTabId = structuredAgentSessionTabId(chatId)
    const homeLayout: PublishedWorkspaceLayout = {
      worktreeId: botHomeKey,
      groups: [{ id: 'grp-bot-return', tabIds: [homeTabId] }],
      groupLayout: { type: 'leaf', groupId: 'grp-bot-return' },
      tabs: [
        {
          id: homeTabId,
          kind: 'agent-session',
          entityId: chatId,
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          createdAt: 1,
          customTitle: 'Home Chat',
          color: null,
          agentSessionAgent: 'claude'
        }
      ],
      editorFiles: [],
      browserTabs: []
    }
    const poppedOutSnapshot = (windowKey: string): WindowOwnershipSnapshot => ({
      claims: [
        {
          windowKey,
          windowNumber: 2,
          claims: [
            {
              kind: 'bot',
              hostId: LOCAL_EXECUTION_HOST_ID,
              botId: 'bot-return',
              homeWorkspaceKey: botHomeKey
            }
          ]
        }
      ],
      ownerByWorkspace: { [botHomeId]: windowKey }
    })

    const { fakeWindow } = installFakeWindow(MAIN_WINDOW_KEY, 'main')
    fakeWindow.api = {
      ...fakeWindow.api,
      runtime: { subscribe: async () => ({ unsubscribe: () => {} }) }
    }

    const store = createTestStore()
    store.setState({
      activeWorktreeId: otherActiveKey,
      groupsByWorktree: {},
      unifiedTabsByWorktree: {},
      structuredChatSleptAtByPaneKey: { [chatPaneKey(chatId)]: null }
    })
    setWindowOwnershipSnapshot(poppedOutSnapshot('win-2'))

    const sync = openWorkspaceLayoutFrameSync(store)
    try {
      sync.start()
      sync.receive({ type: 'snapshot', epoch: 'e1', seq: 1, workspaces: [] })
      await Promise.resolve()

      // Order A: returning layout frame arrives BEFORE ownership snapshot returns to main.
      sync.receive({
        type: 'records',
        epoch: 'e1',
        seq: 2,
        workspaces: [{ change: 'layout', key: botHomeKey, layout: homeLayout }]
      })
      await Promise.resolve()
      expect(store.getState().unifiedTabsByWorktree[botHomeKey]).toBeUndefined()

      setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
      await Promise.resolve()
      expect(store.getState().activeWorktreeId).toBe(otherActiveKey)
      expect(store.getState().unifiedTabsByWorktree[botHomeKey]?.map((t) => t.id)).toEqual([
        homeTabId
      ])
      expect(selectIsSleepingWorktree(store.getState(), botHomeKey)).toBe(false)

      // Pop out again: main evicts botHomeKey; departure clears any pending arrival admission.
      setWindowOwnershipSnapshot(poppedOutSnapshot('win-2'))
      sync.receive({
        type: 'records',
        epoch: 'e1',
        seq: 3,
        workspaces: [{ change: 'removed', key: botHomeKey }]
      })
      await Promise.resolve()
      expect(store.getState().unifiedTabsByWorktree[botHomeKey]).toBeUndefined()

      // Order B: ownership snapshot returns BEFORE layout frame arrives; departure before frame cancels admission.
      setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
      expect(framesDrawWorkspace(store.getState())(botHomeKey)).toBe(true)
      setWindowOwnershipSnapshot(poppedOutSnapshot('win-3'))
      expect(framesDrawWorkspace(store.getState())(botHomeKey)).toBe(false)

      // Return to main, then receive the layout frame: flushes immediately without clicking.
      setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
      sync.receive({
        type: 'records',
        epoch: 'e1',
        seq: 4,
        workspaces: [{ change: 'layout', key: botHomeKey, layout: homeLayout }]
      })
      await Promise.resolve()
      expect(store.getState().unifiedTabsByWorktree[botHomeKey]?.map((t) => t.id)).toEqual([
        homeTabId
      ])
      expect(selectIsSleepingWorktree(store.getState(), botHomeKey)).toBe(false)
    } finally {
      sync.close()
      resetOwnershipArrivedWorkspacesForTests()
    }
  })
})
