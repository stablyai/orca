import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import {
  buildBrowserPage,
  buildWorkspaceFromPage
} from '@/store/slices/browser/pages/browser-page-records'
import * as structuralEquality from '../../../../../shared/collections/structural-value-equality'
import * as launchPersistence from '../../agent-session/launch/structured-agent-session-launch-persistence'
import * as fileHostOwnership from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import { forgetWindowLayoutCopies } from './main-owned-session-saves'
import type { SessionApi } from './workspace-session-host-persistence'
import { buildHostSessionRouting } from './workspace-session-host-persistence'
import {
  createSessionWriteSubscriber,
  type WorkspaceSessionWrite
} from './session-write-subscriber'
import { subscribeWorkspaceSessionHostWrites } from './workspace-session-host-write-subscriber'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { applyWorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'

// Perf contract (#45731): one background title change rebuilt and routed every workspace's saved tabs and layouts,
// so the write walked and deep-compared the whole fleet. Counts deep compares and keys routed to a host.

const DEBOUNCE_MS = 150
const OVER_CAP_TAB_IDS = new Set(['tab-0-b', 'tab-1-b'])
// Paired legacy runtime partitions keep renderer-driven keyed session writes under main-owned local layout.
const RUNTIME_HOST_ID = 'runtime:env-1' as const

let prevOracle: string | undefined

beforeEach(() => {
  vi.useFakeTimers()
  // The test-only cache oracle intentionally recomputes the whole store at small N, masking O(1) counters.
  prevOracle = process.env[LAYOUT_CACHE_ORACLE_ENV]
  delete process.env[LAYOUT_CACHE_ORACLE_ENV]
})
afterEach(() => {
  if (prevOracle === undefined) {
    delete process.env[LAYOUT_CACHE_ORACLE_ENV]
  } else {
    process.env[LAYOUT_CACHE_ORACLE_ENV] = prevOracle
  }
  vi.useRealTimers()
})

// Paired runtime partition, rebuilt from each entries patch the way main applies it.
function receivingMain() {
  const partitions = new Map<string, WorkspaceSessionState>()
  let nextFault: 'reject' | 'fence' | 'loseReply' | undefined
  const api: SessionApi = {
    get: async (hostId = 'local') => partitions.get(hostId) ?? getDefaultWorkspaceSession(),
    patch: async () => {},
    patchEntries: async (patch, hostId = 'local') => {
      if (hostId === RUNTIME_HOST_ID) {
        const fault = nextFault
        nextFault = undefined
        if (fault === 'reject') {
          throw new Error('main rejected the save')
        }
        if (fault === 'fence') {
          return { status: 'skipped' }
        }
        const before = partitions.get(hostId) ?? getDefaultWorkspaceSession()
        partitions.set(hostId, { ...before, ...applyWorkspaceSessionEntriesPatch(before, patch) })
        if (fault === 'loseReply') {
          throw new Error('reply lost after main applied the save')
        }
        return { status: 'applied' }
      }
      const before = partitions.get(hostId) ?? getDefaultWorkspaceSession()
      partitions.set(hostId, { ...before, ...applyWorkspaceSessionEntriesPatch(before, patch) })
      return { status: 'applied' }
    }
  }
  return {
    api,
    stored: () => partitions.get(RUNTIME_HOST_ID) ?? getDefaultWorkspaceSession(),
    faultNextSave: (fault: NonNullable<typeof nextFault>) => {
      nextFault = fault
    }
  }
}

async function workForTitleChanges(size: number) {
  const store = createTestStore()
  const main = receivingMain()
  const sessionApi = main.api
  const acknowledged = new AcknowledgedWorkspaceSessionEntries()
  const stop = subscribeWorkspaceSessionHostWrites({
    store,
    api: sessionApi,
    acknowledged,
    debounceMs: DEBOUNCE_MS
  })
  try {
    const worktrees = Array.from({ length: size }, (_, index) =>
      makeWorktree({
        id: `${TEST_REPO.id}::/wt-${index}`,
        repoId: TEST_REPO.id,
        path: `/wt-${index}`,
        hostId: RUNTIME_HOST_ID
      })
    )
    seedStore(store, {
      repos: [{ ...TEST_REPO, executionHostId: RUNTIME_HOST_ID }],
      worktreesByRepo: { [TEST_REPO.id]: worktrees },
      activeWorktreeId: worktrees[0]!.id
    })
    for (const [index, worktree] of worktrees.entries()) {
      store.getState().createTab(worktree.id, undefined, undefined, { id: `tab-${index}-a` })
      store.getState().createTab(worktree.id, undefined, undefined, { id: `tab-${index}-b` })
    }
    // Saved scrollback on every tab: paired runtime partitions keep live scrollback,
    // and two dormant tabs hold more than the session cap in both scrollback homes, so they are capped.
    const { tabsByWorktree, terminalLayoutsByTabId } = store.getState()
    const overCap = 'x'.repeat(600 * 1024)
    const scrollbackOf = (tabId: string) =>
      OVER_CAP_TAB_IDS.has(tabId) ? overCap : `scrollback of ${tabId}`
    store.setState({
      tabsByWorktree: Object.fromEntries(
        Object.entries(tabsByWorktree).map(([worktreeId, tabs]) => [
          worktreeId,
          tabs.map((tab) => (tab.id.endsWith('-a') ? { ...tab, ptyId: `pty-${tab.id}` } : tab))
        ])
      ),
      terminalLayoutsByTabId: Object.fromEntries(
        Object.entries(terminalLayoutsByTabId).map(([tabId, layout]) => [
          tabId,
          { ...layout, buffersByLeafId: { 'leaf-1': scrollbackOf(tabId) } }
        ])
      ),
      localOnlyScrollbackByTabId: Object.fromEntries(
        [...OVER_CAP_TAB_IDS].map((tabId) => [tabId, { 'leaf-2': overCap }])
      ),
      // An editor shown in wt-2 for a file wt-1 owns: saves move it into wt-1.
      openFiles: [makeOpenFile({ id: 'file-of-wt-1', worktreeId: worktrees[1]!.id })],
      workspaceSessionReady: true,
      hydrationSucceeded: true
    })
    store.getState().createUnifiedTab(worktrees[2]!.id, 'editor', {
      id: 'editor-in-wt-2',
      entityId: 'file-of-wt-1',
      label: 'file.ts'
    })
    // The first save sends whole fields and main acknowledges them.
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)

    // Editing replaces the open-file list but moves no editor tab.
    store.setState((state) => ({
      openFiles: state.openFiles.map((file) => ({ ...file, language: 'markdown' }))
    }))
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)

    const deepCompares = vi.spyOn(structuralEquality, 'structuralValuesEqual')
    const routedKeys = vi.spyOn(buildHostSessionRouting(store.getState()), 'hostIdByWorktreeId')
    const slotSignatureBuilds = vi.spyOn(launchPersistence, 'structuredLaunchSlotSignatures')
    const hostUnions = vi.spyOn(acknowledged, 'settledHosts')
    store.getState().updateTabTitle('tab-3-b', 'Claude Code — Renamed by agent')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    // Read now: the whole retry after the rejection below would rewrite it either way.
    const measuredStored = main.stored()
    const measuredTitle = measuredStored.tabsByWorktree[worktrees[3]!.id]?.find(
      (tab) => tab.id === 'tab-3-b'
    )?.title
    const measuredScrollback = {
      liveStripped: measuredStored.terminalLayoutsByTabId['tab-0-a']?.buffersByLeafId === undefined,
      dormantLayoutCapped:
        (measuredStored.terminalLayoutsByTabId['tab-0-b']?.buffersByLeafId?.['leaf-1']?.length ??
          Infinity) < overCap.length,
      dormantLocalCapped:
        (measuredStored.localOnlyScrollbackByTabId?.['tab-0-b']?.['leaf-2']?.length ?? Infinity) <
        overCap.length
    }
    const counts = {
      deepCompares: deepCompares.mock.calls.length,
      routedKeys: routedKeys.mock.calls.length,
      slotSignatureBuilds: slotSignatureBuilds.mock.calls.length,
      hostUnions: hostUnions.mock.calls.length
    }
    hostUnions.mockRestore()
    deepCompares.mockRestore()
    routedKeys.mockRestore()
    slotSignatureBuilds.mockRestore()

    // The open files were proven placement-equal by that save: the next title skips the proof.
    const placementChecks = vi.spyOn(fileHostOwnership, 'getOpenFileExecutionHostId')
    store.getState().updateTabTitle('tab-7-b', 'Claude Code — Second title')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    const repeatedPlacementChecks = placementChecks.mock.calls.length
    placementChecks.mockRestore()

    // Saves that fall back to the whole path read launch slots once, not once per attempt.
    const fallbackSlotBuilds = vi.spyOn(launchPersistence, 'structuredLaunchSlotSignatures')
    // The moved editor's file now opens over SSH: its saved tab in wt-1 must follow, even when the
    // next title change is in a workspace that holds neither end of the move.
    store.setState((state) => ({
      openFiles: state.openFiles.map((file) => ({ ...file, externalSshTargetId: 'target-1' }))
    }))
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    store.getState().updateTabTitle('tab-6-a', 'Claude Code — Third workspace')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    const movedEditorHost = main
      .stored()
      .unifiedTabs?.[worktrees[1]!.id]?.find((tab) => tab.id === 'editor-in-wt-2')?.executionHostId
    // A title in the workspace that receives the moved editor must keep that editor saved.
    store.getState().updateTabTitle('tab-1-a', 'Claude Code — Owner renamed')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    const ownerUnifiedTabs = main.stored().unifiedTabs?.[worktrees[1]!.id]
    const ownerTabs = ownerUnifiedTabs?.map((tab) => tab.entityId)
    const ownerLabel = ownerUnifiedTabs?.find((tab) => tab.entityId === 'tab-1-a')?.label
    // A rejected title save is still owed, and is sent with the next one.
    main.faultNextSave('reject')
    store.getState().updateTabTitle('tab-4-a', 'Claude Code — Rejected once')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    store.getState().updateTabTitle('tab-5-a', 'Claude Code — After the rejection')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)

    const fallbackSlotReads = fallbackSlotBuilds.mock.calls.length
    fallbackSlotBuilds.mockRestore()
    main.faultNextSave('fence')
    store.getState().updateTabTitle('tab-8-a', 'Claude Code — Fenced write')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 4)
    const fencedTitle = main.stored().tabsByWorktree[worktrees[8]!.id]?.[0]?.title
    store.getState().updateTabTitle('tab-9-a', 'Claude Code — Unfenced write')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    main.faultNextSave('loseReply')
    store.getState().updateTabTitle('tab-10-a', '⠙ Claude Code — Lost reply')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    store.getState().updateTabTitle('tab-10-a', '✳ Claude Code — Latest reply')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    const stored = main.stored()
    const titleOf = (index: number, tabId: string) =>
      stored.tabsByWorktree[worktrees[index]!.id]?.find((tab) => tab.id === tabId)?.title
    return {
      ...counts,
      repeatedPlacementChecks,
      measuredScrollback,
      titles: [measuredTitle, titleOf(1, 'tab-1-a'), titleOf(4, 'tab-4-a'), titleOf(5, 'tab-5-a')],
      ownerTabs,
      ownerLabel,
      movedEditorHost,
      fallbackSlotReads,
      fenceStayedPending: fencedTitle !== 'Claude Code — Fenced write',
      recoveredTitles: [titleOf(8, 'tab-8-a'), titleOf(9, 'tab-9-a'), titleOf(10, 'tab-10-a')]
    }
  } finally {
    stop()
  }
}

it('a title change compares and routes only its workspace’s entries at N and 10N, and saves what the whole path saves', async () => {
  const expected = {
    deepCompares: 3,
    routedKeys: 5,
    slotSignatureBuilds: 1,
    hostUnions: 1,
    repeatedPlacementChecks: 0,
    measuredScrollback: {
      liveStripped: false,
      dormantLayoutCapped: true,
      dormantLocalCapped: true
    },
    titles: [
      'Claude Code — Renamed by agent',
      'Claude Code — Owner renamed',
      'Claude Code — Rejected once',
      'Claude Code — After the rejection'
    ],
    ownerTabs: ['tab-1-a', 'tab-1-b', 'file-of-wt-1'],
    ownerLabel: 'Claude Code — Owner renamed',
    movedEditorHost: 'ssh:target-1',
    fallbackSlotReads: 4,
    fenceStayedPending: true,
    recoveredTitles: [
      'Claude Code — Fenced write',
      'Claude Code — Unfenced write',
      '✳ Claude Code — Latest reply'
    ]
  }
  expect(await workForTitleChanges(20)).toEqual(expected)
  expect(await workForTitleChanges(200)).toEqual(expected)
})

it('strips live local tab scrollback while keeping capped dormant scrollback in the local view record', async () => {
  const store = createTestStore()
  const views: WindowViewRecord[] = []
  const sessionApi: SessionApi = {
    get: async () => getDefaultWorkspaceSession(),
    patch: async (_patch, _hostId, view) => {
      if (view) {
        views.push(view)
      }
    },
    patchEntries: async (_patch, _hostId, view) => {
      if (view) {
        views.push(view)
      }
      return { status: 'applied' }
    }
  }
  const acknowledged = new AcknowledgedWorkspaceSessionEntries()
  const stop = subscribeWorkspaceSessionHostWrites({
    store,
    api: sessionApi,
    acknowledged,
    debounceMs: DEBOUNCE_MS
  })
  try {
    const worktree = makeWorktree({
      id: `${TEST_REPO.id}::/wt-local`,
      repoId: TEST_REPO.id,
      path: '/wt-local'
    })
    seedStore(store, {
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: [worktree] },
      activeWorktreeId: worktree.id
    })
    store.getState().createTab(worktree.id, undefined, undefined, { id: 'tab-live' })
    store.getState().createTab(worktree.id, undefined, undefined, { id: 'tab-dormant' })
    const { tabsByWorktree, terminalLayoutsByTabId } = store.getState()
    const liveLeafId = terminalLayoutsByTabId['tab-live']!.activeLeafId!
    const dormantLeafId = terminalLayoutsByTabId['tab-dormant']!.activeLeafId!
    const overCap = 'x'.repeat(600 * 1024)
    store.setState({
      tabsByWorktree: {
        ...tabsByWorktree,
        [worktree.id]: tabsByWorktree[worktree.id]!.map((tab) =>
          tab.id === 'tab-live' ? { ...tab, ptyId: 'pty-live' } : tab
        )
      },
      terminalLayoutsByTabId: {
        ...terminalLayoutsByTabId,
        'tab-live': {
          ...terminalLayoutsByTabId['tab-live']!,
          buffersByLeafId: { [liveLeafId]: 'live local scrollback' }
        },
        'tab-dormant': {
          ...terminalLayoutsByTabId['tab-dormant']!,
          buffersByLeafId: { [dormantLeafId]: overCap }
        }
      },
      workspaceSessionReady: true,
      hydrationSucceeded: true
    })
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)

    const savedScrollback = views.at(-1)?.scrollback
    expect(savedScrollback?.[liveLeafId]).toBeUndefined()
    const dormantScrollback = savedScrollback?.[dormantLeafId]?.buffer
    expect(dormantScrollback).toBeDefined()
    expect(dormantScrollback!.length).toBeLessThan(overCap.length)
  } finally {
    stop()
    forgetWindowLayoutCopies()
  }
})

it('saves an animated inline icon once, and its newest frame with the next real change', async () => {
  const url = 'http://127.0.0.1:3773/app'
  const store = createTestStore()
  const worktree = makeWorktree({ id: `${TEST_REPO.id}::/wt-0`, repoId: TEST_REPO.id })
  const page = buildBrowserPage('browser-1', worktree.id, url)
  seedStore(store, {
    repos: [TEST_REPO],
    worktreesByRepo: { [TEST_REPO.id]: [worktree] },
    activeWorktreeId: worktree.id,
    browserPagesByWorkspace: { 'browser-1': [page] },
    browserTabsByWorktree: {
      [worktree.id]: [buildWorkspaceFromPage('browser-1', worktree.id, page, [page.id])]
    },
    workspaceSessionReady: true,
    hydrationSucceeded: true
  })
  store.getState().addBrowserHistoryEntry(url, 'App')
  const writes: WorkspaceSessionWrite[] = []
  const stop = createSessionWriteSubscriber({
    store,
    persist: (write) => {
      writes.push(write)
    }
  })
  const writesAfter = async (updates: { faviconUrl?: string | null; title?: string }) => {
    const before = writes.length
    store.getState().updateBrowserPageState(page.id, updates)
    await vi.advanceTimersByTimeAsync(250)
    return writes.length - before
  }
  const frame = (index: number) => `data:image/png;base64,${index}`
  try {
    await vi.advanceTimersByTimeAsync(250)
    expect(await writesAfter({ faviconUrl: frame(0) })).toBe(1)
    let swapWrites = 0
    for (let index = 1; index < 40; index += 1) {
      swapWrites += await writesAfter({ faviconUrl: frame(index) })
    }
    expect(swapWrites).toBe(0)
    expect(store.getState().browserPagesByWorkspace['browser-1']?.[0]?.faviconUrl).toBe(frame(39))
    expect(store.getState().browserUrlHistory[0]?.faviconUrl).toBe(frame(39))

    expect(await writesAfter({ title: 'Renamed' })).toBe(1)
    const saved = writes.at(-1)?.patch
    expect(saved?.browserPagesByWorkspace?.['browser-1']?.[0]?.faviconUrl).toBe(frame(39))
    expect(saved?.browserTabsByWorktree?.[worktree.id]?.[0]?.faviconUrl).toBe(frame(39))

    expect(await writesAfter({ faviconUrl: 'https://example.com/icon.png' })).toBe(1)
    expect(await writesAfter({ faviconUrl: frame(0) })).toBe(1)
    expect(await writesAfter({ faviconUrl: null })).toBe(1)
    expect(writes.at(-1)?.patch.browserUrlHistory?.[0]?.faviconUrl).toBeNull()
  } finally {
    stop()
  }
})
