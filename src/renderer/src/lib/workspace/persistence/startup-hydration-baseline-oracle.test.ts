import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import {
  diffJsonValues,
  LAYOUT_CACHE_ORACLE_ENV
} from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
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

function makeTerminalTab(worktreeId: string, id: string, ptyId: string | null = null) {
  return {
    id,
    ptyId,
    worktreeId,
    title: 'Shell',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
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
      seedHydratedMainOwnedSessionBaselines({ [LOCAL_EXECUTION_HOST_ID]: hydratedSession })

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

  it('matches unseeded full-recompute startup parity across reconnect, host chat labels, gate open, and post-startup edit', async () => {
    const repo = { ...TEST_REPO, id: 'repo-local', executionHostId: 'local' as const }
    const wtA = makeWorktree({ id: 'repo-local::/wt-a', repoId: 'repo-local', path: '/wt-a' })
    const wtB = makeWorktree({ id: 'repo-local::/wt-b', repoId: 'repo-local', path: '/wt-b' })
    const wtC = makeWorktree({ id: 'repo-local::/wt-c', repoId: 'repo-local', path: '/wt-c' })
    const termA = makeTerminalTab(wtA.id, 'term-a', 'pty-old')
    const chatB = makeChatTab(wtB.id, 'chat-b', 'grp-b', 'Codex')
    const browserB = makeBrowserTab(wtB.id, 'browser-b', 'grp-b', 'Localhost')
    const chatC = makeChatTab(wtC.id, 'chat-c', 'grp-c', 'Claude')
    const termUnifiedA: Tab = {
      id: termA.id,
      entityId: termA.id,
      worktreeId: wtA.id,
      groupId: 'grp-a',
      contentType: 'terminal',
      label: 'Shell',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }

    const buildInitialStore = () => {
      const store = createTestStore()
      seedStore(store, {
        workspaceSessionReady: true,
        hydrationSucceeded: false,
        repos: [repo],
        worktreesByRepo: { [repo.id]: [wtA, wtB, wtC] },
        activeRepoId: repo.id,
        activeWorktreeId: wtA.id,
        activeWorkspaceKey: worktreeWorkspaceKey(wtA.id),
        activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
        activeTabIdByWorktree: { [wtA.id]: termA.id, [wtB.id]: chatB.id, [wtC.id]: chatC.id },
        activeTabTypeByWorktree: {
          [wtA.id]: 'terminal',
          [wtB.id]: 'agent-session',
          [wtC.id]: 'agent-session'
        },
        tabsByWorktree: { [wtA.id]: [termA] },
        ptyIdsByTabId: { [termA.id]: ['pty-old'] },
        unifiedTabsByWorktree: {
          [wtA.id]: [termUnifiedA],
          [wtB.id]: [chatB, browserB],
          [wtC.id]: [chatC]
        },
        groupsByWorktree: {
          [wtA.id]: [makeGroup(wtA.id, 'grp-a', [termA.id])],
          [wtB.id]: [makeGroup(wtB.id, 'grp-b', [chatB.id, browserB.id])],
          [wtC.id]: [makeGroup(wtC.id, 'grp-c', [chatC.id])]
        },
        layoutByWorktree: {
          [wtA.id]: { type: 'leaf', groupId: 'grp-a' },
          [wtB.id]: { type: 'leaf', groupId: 'grp-b' },
          [wtC.id]: { type: 'leaf', groupId: 'grp-c' }
        },
        activeGroupIdByWorktree: { [wtA.id]: 'grp-a', [wtB.id]: 'grp-b', [wtC.id]: 'grp-c' },
        lastVisitedAtByWorktreeId: {
          [wtA.id]: 1_700_000_000_000,
          [wtB.id]: 1_700_000_000_001,
          [wtC.id]: 1_700_000_000_002
        }
      })
      return store
    }

    const hostLabels = [
      { worktreeId: wtB.id, tabId: chatB.id, label: 'Investigate startup latency' },
      { worktreeId: wtC.id, tabId: chatC.id, label: 'Review PR comments' }
    ]

    const runStartupScenario = async (useSeededBaseline: boolean) => {
      windowAcknowledgedSessionEntries.forget()
      forgetWindowLayoutCopies()
      registerSessionWriteBaselineRunner(null)
      const store = buildInitialStore()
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
        if (useSeededBaseline) {
          seedHydratedMainOwnedSessionBaselines({ [LOCAL_EXECUTION_HOST_ID]: hydratedSession })
        }
        // Step 1: Terminal reconnect publishes a new PTY ID for wtA only.
        store.setState({
          ptyIdsByTabId: { [termA.id]: ['pty-reconnected'] },
          tabsByWorktree: { [wtA.id]: [{ ...termA, ptyId: 'pty-reconnected' }] }
        })
        // Step 2: Structured chat restore applies host-computed titles for wtB and wtC.
        if (useSeededBaseline) {
          runWithUnifiedTabBaselineUpdate(() => {
            store.getState().setTabLabels(hostLabels)
          })
          windowAcknowledgedSessionEntries.acknowledgeDrawnChatLabels(
            LOCAL_EXECUTION_HOST_ID,
            hostLabels
          )
          syncHostDrawnChatLabelsInWindowLayoutCopy(LOCAL_EXECUTION_HOST_ID, hostLabels)
        } else {
          store.getState().setTabLabels(hostLabels)
        }
        // Step 3: Unlock write gate and flush startup writes.
        store.getState().setHydrationSucceeded(true)
        await flushNow()
        const afterStartupCallCount = patchEntriesCalls.length

        // Step 4: Post-startup user edit on wtB (browser tab title change).
        store.getState().setTabLabel(browserB.id, 'Design Doc')
        await flushNow()

        const mergedTabLabels: Record<string, Record<string, string>> = {
          [wtB.id]: {
            [chatB.id]: 'Investigate startup latency',
            [browserB.id]: 'Localhost'
          },
          [wtC.id]: { [chatC.id]: 'Review PR comments' }
        }
        for (const call of patchEntriesCalls) {
          if (!call.view?.tabLabels) {
            continue
          }
          for (const [wtId, labels] of Object.entries(call.view.tabLabels)) {
            mergedTabLabels[wtId] = { ...mergedTabLabels[wtId], ...labels }
          }
        }
        return {
          startupCalls: patchEntriesCalls.slice(0, afterStartupCallCount),
          editCalls: patchEntriesCalls.slice(afterStartupCallCount),
          mergedTabLabels,
          finalPayload: buildWorkspaceSessionPayload(store.getState())
        }
      } finally {
        unsub()
      }
    }

    const seeded = await runStartupScenario(true)
    const unseeded = await runStartupScenario(false)

    // Seeded startup must not echo host-titled wtB or wtC.
    const startupWorkspaces = new Set(
      seeded.startupCalls.flatMap((call) => call.view?.workspaces ?? [])
    )
    expect(startupWorkspaces.has(wtB.id)).toBe(false)
    expect(startupWorkspaces.has(wtC.id)).toBe(false)

    // Post-startup edit on wtB emits only wtB with the merged host chat title + edited browser label.
    expect(seeded.editCalls.length).toBeGreaterThan(0)
    const editView = seeded.editCalls.at(-1)?.view
    expect(editView?.workspaces).toEqual([wtB.id])
    expect(editView?.tabLabels?.[wtB.id]).toEqual({
      [chatB.id]: 'Investigate startup latency',
      [browserB.id]: 'Design Doc'
    })

    // Final merged state matches the unseeded full-recompute run identically.
    expect(
      diffJsonValues('mergedTabLabels', seeded.mergedTabLabels, unseeded.mergedTabLabels)
    ).toEqual([])
    expect(diffJsonValues('finalPayload', seeded.finalPayload, unseeded.finalPayload)).toEqual([])
  })
})
