import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import { worktreeWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  forgetWindowLayoutCopies,
  syncHostDrawnChatLabelsInWindowLayoutCopy
} from './main-owned-session-saves'
import { setWindowOwnership } from './main-owned-session-write-dedup.test-fixture'
import {
  createSessionWriteSubscriber,
  type WorkspaceSessionWrite
} from './session-write-subscriber'
import {
  registerSessionWriteBaselineRunner,
  runWithUnifiedTabBaselineUpdate,
  seedHydratedMainOwnedSessionBaselines
} from './window-layout-copy-state'
import { buildWorkspaceSessionPayload } from './workspace-session'
import { windowAcknowledgedSessionEntries } from './workspace-session-acknowledged-entries'
import type { SessionApi } from './workspace-session-host-persistence'
import { subscribeWorkspaceSessionHostWrites } from './workspace-session-host-write-subscriber'

function makeChatTab(worktreeId: string, id: string, groupId: string, label: string): Tab {
  return {
    id,
    entityId: `session-${id}`,
    worktreeId,
    groupId,
    contentType: 'agent-session',
    label,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

function makeBrowserTab(worktreeId: string, id: string, groupId: string, label: string): Tab {
  return {
    id,
    entityId: `page-${id}`,
    worktreeId,
    groupId,
    contentType: 'browser',
    label,
    customLabel: null,
    color: null,
    sortOrder: 1,
    createdAt: 2
  }
}

function makeGroup(worktreeId: string, id: string, tabIds: string[]): TabGroup {
  return {
    id,
    worktreeId,
    activeTabId: tabIds[0] ?? null,
    tabOrder: tabIds
  }
}

type RecordedPatchEntriesCall = {
  hostId: string | undefined
  patch: WorkspaceSessionEntriesPatch
  view: WindowViewRecord | undefined
}

function createRecordingSessionApi() {
  const patchEntriesCalls: RecordedPatchEntriesCall[] = []
  const patchCalls: {
    hostId: string | undefined
    patch: WorkspaceSessionPatch
    view: WindowViewRecord | undefined
  }[] = []
  const api: SessionApi = {
    get: vi.fn(async () => getDefaultWorkspaceSession()),
    patch: vi.fn(async (patch, hostId, view) => {
      patchCalls.push({ hostId, patch, view })
    }),
    patchEntries: vi.fn(async (patch, hostId, view) => {
      patchEntriesCalls.push({ hostId, patch, view })
      return { status: 'applied' as const }
    })
  }
  return { api, patchEntriesCalls, patchCalls }
}

describe('startup hydration baseline and host chat label oracle', () => {
  let prevOracle: string | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    prevOracle = process.env[LAYOUT_CACHE_ORACLE_ENV]
    process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
    setWindowOwnership({ windowKey: MAIN_WINDOW_KEY, windowKind: 'main' })
    windowAcknowledgedSessionEntries.forget()
    forgetWindowLayoutCopies()
    registerSessionWriteBaselineRunner(null)
  })

  afterEach(() => {
    registerSessionWriteBaselineRunner(null)
    windowAcknowledgedSessionEntries.forget()
    forgetWindowLayoutCopies()
    setWindowOwnership(null)
    if (prevOracle === undefined) {
      delete process.env[LAYOUT_CACHE_ORACLE_ENV]
    } else {
      process.env[LAYOUT_CACHE_ORACLE_ENV] = prevOracle
    }
    vi.useRealTimers()
  })

  it('persists a pre-gate user customLabel in session-write-subscriber even when host drawn chat labels run before hydration succeeds', async () => {
    const repo = { ...TEST_REPO, id: 'repo-local', executionHostId: 'local' as const }
    const wtA = makeWorktree({ id: 'repo-local::/wt-a', repoId: 'repo-local', path: '/wt-a' })
    const wtB = makeWorktree({ id: 'repo-local::/wt-b', repoId: 'repo-local', path: '/wt-b' })
    const chatA = makeChatTab(wtA.id, 'chat-a', 'grp-a', 'Claude')
    const chatB = makeChatTab(wtB.id, 'chat-b', 'grp-b', 'Codex')

    const store = createTestStore()
    seedStore(store, {
      workspaceSessionReady: true,
      hydrationSucceeded: false,
      repos: [repo],
      worktreesByRepo: { [repo.id]: [wtA, wtB] },
      activeRepoId: repo.id,
      activeWorktreeId: wtA.id,
      activeWorkspaceKey: worktreeWorkspaceKey(wtA.id),
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      activeTabIdByWorktree: { [wtA.id]: chatA.id, [wtB.id]: chatB.id },
      activeTabTypeByWorktree: { [wtA.id]: 'agent-session', [wtB.id]: 'agent-session' },
      unifiedTabsByWorktree: { [wtA.id]: [chatA], [wtB.id]: [chatB] },
      groupsByWorktree: {
        [wtA.id]: [makeGroup(wtA.id, 'grp-a', [chatA.id])],
        [wtB.id]: [makeGroup(wtB.id, 'grp-b', [chatB.id])]
      },
      layoutByWorktree: {
        [wtA.id]: { type: 'leaf', groupId: 'grp-a' },
        [wtB.id]: { type: 'leaf', groupId: 'grp-b' }
      },
      activeGroupIdByWorktree: { [wtA.id]: 'grp-a', [wtB.id]: 'grp-b' },
      lastVisitedAtByWorktreeId: { [wtA.id]: 1_700_000_000_000, [wtB.id]: 1_700_000_000_001 }
    })

    const persisted: WorkspaceSessionWrite[] = []
    let flushNow: () => Promise<void> = async () => {}
    let runHydration: (apply: () => void) => void = (apply) => apply()
    let runUnifiedTabBaselineUpdate: (apply: () => void) => void = (apply) => apply()
    const unsub = createSessionWriteSubscriber({
      store,
      persist: (payload) => {
        persisted.push(payload)
        return Promise.resolve()
      },
      onReady: (controls) => {
        flushNow = controls.flushNow
        runHydration = controls.runHydration
        runUnifiedTabBaselineUpdate = controls.runUnifiedTabBaselineUpdate
      }
    })

    try {
      // 1. Hydration baseline seeded while gate is closed.
      runHydration(() => {})

      // 2. User sets customLabel on workspace A before hydrationSucceeded becomes true.
      store.getState().setTabCustomLabel(chatA.id, 'My Custom Chat', { recordInteraction: false })

      // 3. Host chat title sync runs while gate is still closed (for both B and A).
      runUnifiedTabBaselineUpdate(() => {
        store.getState().setTabLabels([
          { worktreeId: wtB.id, tabId: chatB.id, label: 'Host Computed B' },
          { worktreeId: wtA.id, tabId: chatA.id, label: 'Host Computed A' }
        ])
      })

      // 4. Write gate opens and flushes.
      store.getState().setHydrationSucceeded(true)
      await flushNow()

      expect(persisted.length).toBe(1)
      expect(persisted[0]?.patch.unifiedTabs?.[wtA.id]?.[0]?.customLabel).toBe('My Custom Chat')
    } finally {
      unsub()
    }
  })

  it('persists pre-gate view edits on main-owned local partition without echoing host-titled sibling workspaces', async () => {
    const repo = { ...TEST_REPO, id: 'repo-local', executionHostId: 'local' as const }
    const wtA = makeWorktree({ id: 'repo-local::/wt-a', repoId: 'repo-local', path: '/wt-a' })
    const wtB = makeWorktree({ id: 'repo-local::/wt-b', repoId: 'repo-local', path: '/wt-b' })
    const chatA = makeChatTab(wtA.id, 'chat-a', 'grp-a', 'Claude')
    const browserA = makeBrowserTab(wtA.id, 'browser-a', 'grp-a', 'Docs')
    const chatB = makeChatTab(wtB.id, 'chat-b', 'grp-b', 'Codex')

    const store = createTestStore()
    seedStore(store, {
      workspaceSessionReady: true,
      hydrationSucceeded: false,
      repos: [repo],
      worktreesByRepo: { [repo.id]: [wtA, wtB] },
      activeRepoId: repo.id,
      activeWorktreeId: wtA.id,
      activeWorkspaceKey: worktreeWorkspaceKey(wtA.id),
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      activeTabIdByWorktree: { [wtA.id]: chatA.id, [wtB.id]: chatB.id },
      activeTabTypeByWorktree: { [wtA.id]: 'agent-session', [wtB.id]: 'agent-session' },
      unifiedTabsByWorktree: { [wtA.id]: [chatA, browserA], [wtB.id]: [chatB] },
      groupsByWorktree: {
        [wtA.id]: [makeGroup(wtA.id, 'grp-a', [chatA.id, browserA.id])],
        [wtB.id]: [makeGroup(wtB.id, 'grp-b', [chatB.id])]
      },
      layoutByWorktree: {
        [wtA.id]: { type: 'leaf', groupId: 'grp-a' },
        [wtB.id]: { type: 'leaf', groupId: 'grp-b' }
      },
      activeGroupIdByWorktree: { [wtA.id]: 'grp-a', [wtB.id]: 'grp-b' },
      lastVisitedAtByWorktreeId: { [wtA.id]: 1_700_000_000_000, [wtB.id]: 1_700_000_000_001 }
    })
    const hydratedSession: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      ...buildWorkspaceSessionPayload(store.getState())
    }

    const { api, patchEntriesCalls } = createRecordingSessionApi()
    let flushNow: () => Promise<void> = async () => {}
    const unsub = subscribeWorkspaceSessionHostWrites({
      store,
      api,
      acknowledged: windowAcknowledgedSessionEntries,
      onReady: (controls) => {
        flushNow = controls.flushNow
        registerSessionWriteBaselineRunner({
          runHydration: controls.runHydration,
          runUnifiedTabBaselineUpdate: controls.runUnifiedTabBaselineUpdate
        })
      }
    })

    try {
      seedHydratedMainOwnedSessionBaselines(
        { [LOCAL_EXECUTION_HOST_ID]: hydratedSession },
        store.getState()
      )

      // User updates a browser tab label in wtA before the write gate opens.
      store.getState().setTabLabel(browserA.id, 'API Reference')

      // Host chat inventory updates chatB (wtB) and chatA (wtA) before the write gate opens.
      const hostLabels = [
        { worktreeId: wtB.id, tabId: chatB.id, label: 'Host Computed B' },
        { worktreeId: wtA.id, tabId: chatA.id, label: 'Host Computed A' }
      ]
      runWithUnifiedTabBaselineUpdate(() => {
        store.getState().setTabLabels(hostLabels)
      })
      windowAcknowledgedSessionEntries.acknowledgeDrawnChatLabels(
        LOCAL_EXECUTION_HOST_ID,
        hostLabels
      )
      syncHostDrawnChatLabelsInWindowLayoutCopy(LOCAL_EXECUTION_HOST_ID, hostLabels)

      store.getState().setHydrationSucceeded(true)
      await flushNow()

      expect(patchEntriesCalls.length).toBeGreaterThan(0)
      const sentViews = patchEntriesCalls
        .map((call) => call.view)
        .filter((view): view is WindowViewRecord => view !== undefined)
      expect(
        sentViews.some((view) => view.tabLabels?.[wtA.id]?.[browserA.id] === 'API Reference')
      ).toBe(true)
      // Workspace B only received a host-computed chat title and must not be echoed back.
      expect(sentViews.some((view) => view.workspaces.includes(wtB.id))).toBe(false)
    } finally {
      unsub()
    }
  })
})
