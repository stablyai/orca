import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { DesktopLayoutView } from '#shared/workspace-layout/persistence/workspace-layout-beside'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { TabGroup, TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import {
  capturePairedLocalSplitLayoutFromState,
  pairedLocalSplitLayoutStore,
  projectPairedServerLayoutWithLocalSplits,
  resetPairedLocalSplitLayoutStateForTests
} from './paired-local-split-layout-controller'
import {
  createPairedSeparateLayoutObserver,
  seedPairedLocalSplitLayoutsOnEnable
} from './paired-local-split-layout-observer'
import { setPairedLocalSplitLayoutHostSupported } from './paired-local-split-layout-pending'

const ENV = 'env-paired-1'
const HOST = toRuntimeExecutionHostId(ENV)
const WS = 'repo-1::/Users/dev/app'

beforeEach(() => {
  setPairedLocalSplitLayoutHostSupported(ENV, true)
})

afterEach(() => {
  resetPairedLocalSplitLayoutStateForTests()
})

function emptyView(): DesktopLayoutView {
  return {
    activeRepoId: null,
    activeWorktreeId: WS,
    activeTabId: null,
    activeTabIdByWorktree: {},
    activeGroupIdByWorktree: {},
    activeFileIdByWorktree: {},
    activeBrowserTabIdByWorktree: {},
    activeTabTypeByWorktree: {},
    markdownFrontmatterVisible: {},
    groups: {},
    lastFocusedAt: {},
    panes: {},
    editorDrafts: {}
  }
}

function makeSplit(first: string, second: string, ratio = 0.5): TabGroupLayoutNode {
  return {
    type: 'split',
    direction: 'horizontal',
    ratio,
    first: { type: 'leaf', groupId: first },
    second: { type: 'leaf', groupId: second }
  }
}

function makeServerLayout(
  groups: { id: string; tabIds: string[] }[],
  groupLayout?: TabGroupLayoutNode
): PublishedWorkspaceLayout {
  return {
    worktreeId: WS,
    groups,
    ...(groupLayout ? { groupLayout } : {}),
    tabs: groups.flatMap((group) =>
      group.tabIds.map((id, index) => ({
        id,
        kind: 'editor' as const,
        entityId: id,
        executionHostId: HOST,
        createdAt: 100 + index,
        customTitle: null,
        color: null
      }))
    ),
    editorFiles: [],
    browserTabs: []
  }
}

describe('createPairedSeparateLayoutObserver', () => {
  it('handles false -> true seeding, local edit persistence, frame ignore, and true -> false restore', () => {
    let enabledCalls = 0
    let disabledCalls = 0
    let applyingFrame = false
    const observer = createPairedSeparateLayoutObserver({
      environmentId: ENV,
      initialSeparate: false,
      isLive: () => true,
      getGated: () => new Set([WS]),
      isApplyingFrame: () => applyingFrame,
      onEnabled: () => {
        enabledCalls += 1
      },
      onDisabled: () => {
        disabledCalls += 1
      }
    })

    const initialGroups: TabGroup[] = [
      { id: 'g1', worktreeId: WS, activeTabId: 't1', tabOrder: ['t1'] },
      { id: 'g2', worktreeId: WS, activeTabId: 't2', tabOrder: ['t2'] }
    ]
    const initialTree = makeSplit('g1', 'g2', 0.4)
    const beforeState = {
      settings: { keepPairedSplitLayoutSeparate: false },
      groupsByWorktree: { [WS]: initialGroups },
      layoutByWorktree: { [WS]: initialTree },
      activeGroupIdByWorktree: { [WS]: 'g1' }
    }
    const enabledState = { ...beforeState, settings: { keepPairedSplitLayoutSeparate: true } }
    observer.onStoreChange(enabledState, beforeState)
    expect(enabledCalls).toBe(1)
    expect(observer.isSeparate()).toBe(true)
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groupLayout).toEqual(initialTree)

    // User resizes locally -> persisted.
    const resizedTree = makeSplit('g1', 'g2', 0.72)
    const resizedState = { ...enabledState, layoutByWorktree: { [WS]: resizedTree } }
    observer.onStoreChange(resizedState, enabledState)
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groupLayout).toEqual(resizedTree)

    // Frame apply write is ignored by user-edit observer.
    applyingFrame = true
    const frameState = {
      ...resizedState,
      layoutByWorktree: { [WS]: { type: 'leaf' as const, groupId: 'r1' } }
    }
    observer.onStoreChange(frameState, resizedState)
    applyingFrame = false
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groupLayout).toEqual(resizedTree)

    // Toggle off -> triggers onDisabled to redraw shared layout.
    const disabledState = { ...resizedState, settings: { keepPairedSplitLayoutSeparate: false } }
    observer.onStoreChange(disabledState, resizedState)
    expect(disabledCalls).toBe(1)
    expect(observer.isSeparate()).toBe(false)
  })

  it('seeds displayed layout on false -> true and resumes shared layout on true -> false', () => {
    const displayedGroups: TabGroup[] = [
      { id: 'g-left', worktreeId: WS, activeTabId: 't1', tabOrder: ['t1'] },
      { id: 'g-right', worktreeId: WS, activeTabId: 't2', tabOrder: ['t2'] }
    ]
    const displayedLayout = makeSplit('g-left', 'g-right', 0.42)

    seedPairedLocalSplitLayoutsOnEnable(ENV, [WS], {
      groupsByWorktree: { [WS]: displayedGroups },
      layoutByWorktree: { [WS]: displayedLayout },
      activeGroupIdByWorktree: { [WS]: 'g-right' }
    })

    const remoteUnsplit = makeServerLayout([{ id: 'remote-single', tabIds: ['t1', 't2'] }], {
      type: 'leaf',
      groupId: 'remote-single'
    })
    const whileEnabled = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      {
        settings: { keepPairedSplitLayoutSeparate: true },
        groupsByWorktree: { [WS]: displayedGroups },
        activeGroupIdByWorktree: { [WS]: 'g-right' }
      },
      remoteUnsplit,
      emptyView()
    )
    expect(whileEnabled.layout.groups).toEqual([
      { id: 'g-left', tabIds: ['t1'] },
      { id: 'g-right', tabIds: ['t2'] }
    ])
    expect(whileEnabled.layout.groupLayout).toEqual(displayedLayout)

    const localMergedGroups: TabGroup[] = [
      { id: 'g-left', worktreeId: WS, activeTabId: 't1', tabOrder: ['t1', 't2'] }
    ]
    capturePairedLocalSplitLayoutFromState(ENV, WS, {
      groupsByWorktree: { [WS]: localMergedGroups },
      layoutByWorktree: { [WS]: { type: 'leaf', groupId: 'g-left' } },
      activeGroupIdByWorktree: { [WS]: 'g-left' }
    })
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groups.map((g) => g.tabIds)).toEqual([
      ['t1', 't2']
    ])

    const remoteShared = makeServerLayout(
      [
        { id: 'r1', tabIds: ['t1'] },
        { id: 'r2', tabIds: ['t2'] }
      ],
      makeSplit('r1', 'r2', 0.33)
    )
    const afterDisable = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      {
        settings: { keepPairedSplitLayoutSeparate: false },
        groupsByWorktree: { [WS]: localMergedGroups },
        activeGroupIdByWorktree: { [WS]: 'g-left' }
      },
      remoteShared,
      emptyView()
    )
    expect(afterDisable.layout).toBe(remoteShared)
  })

  it('snapshots displayed eligible workspaces on pre-snapshot enable while preserving startup restore', () => {
    const staleTreeA = makeSplit('old-1', 'old-2', 0.25)
    pairedLocalSplitLayoutStore.set(HOST, WS, {
      groups: [
        { id: 'old-1', tabIds: ['t1'], activeTabId: 't1', recentTabIds: ['t1'] },
        { id: 'old-2', tabIds: ['t2'], activeTabId: 't2', recentTabIds: ['t2'] }
      ],
      groupLayout: staleTreeA,
      activeGroupId: 'old-1',
      updatedAt: 100
    })

    const displayedTreeB = makeSplit('cur-1', 'cur-2', 0.65)
    const displayedGroupsB: TabGroup[] = [
      { id: 'cur-1', worktreeId: WS, activeTabId: 't1', tabOrder: ['t1'] },
      { id: 'cur-2', worktreeId: WS, activeTabId: 't2', tabOrder: ['t2'] }
    ]
    const otherGroups: TabGroup[] = [
      { id: 'other-g', worktreeId: 'local-ws', activeTabId: 'x', tabOrder: ['x'] }
    ]
    const observer = createPairedSeparateLayoutObserver({
      environmentId: ENV,
      initialSeparate: false,
      isLive: () => false,
      getGated: () => new Set(),
      isOwnedWorkspace: (id) => id === WS,
      isApplyingFrame: () => false,
      onEnabled: () => {},
      onDisabled: () => {}
    })

    const before = {
      settings: { keepPairedSplitLayoutSeparate: false },
      groupsByWorktree: { [WS]: displayedGroupsB, 'local-ws': otherGroups },
      layoutByWorktree: {
        [WS]: displayedTreeB,
        'local-ws': { type: 'leaf' as const, groupId: 'other-g' }
      },
      activeGroupIdByWorktree: { [WS]: 'cur-2', 'local-ws': 'other-g' }
    }
    observer.onStoreChange({ ...before, settings: { keepPairedSplitLayoutSeparate: true } }, before)

    // Pre-snapshot enable snapshots displayed layout B for WS and skips unrelated workspaces.
    expect(pairedLocalSplitLayoutStore.get(HOST, 'local-ws')).toBeNull()
    const firstSnapshot = makeServerLayout([{ id: 'r1', tabIds: ['t1', 't2'] }], {
      type: 'leaf',
      groupId: 'r1'
    })
    const projectedAfterEnable = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      { ...before, settings: { keepPairedSplitLayoutSeparate: true } },
      firstSnapshot,
      emptyView()
    )
    expect(projectedAfterEnable.layout.groupLayout).toEqual(displayedTreeB)

    // Ordinary startup with initialSeparate: true does NOT overwrite saved layout A before snapshot.
    pairedLocalSplitLayoutStore.set(HOST, WS, {
      groups: [
        { id: 'old-1', tabIds: ['t1'], activeTabId: 't1', recentTabIds: ['t1'] },
        { id: 'old-2', tabIds: ['t2'], activeTabId: 't2', recentTabIds: ['t2'] }
      ],
      groupLayout: staleTreeA,
      activeGroupId: 'old-1',
      updatedAt: 200
    })
    const startupObserver = createPairedSeparateLayoutObserver({
      environmentId: ENV,
      initialSeparate: true,
      isLive: () => false,
      getGated: () => new Set(),
      isOwnedWorkspace: (id) => id === WS,
      isApplyingFrame: () => false,
      onEnabled: () => {},
      onDisabled: () => {}
    })
    const enabledBefore = { ...before, settings: { keepPairedSplitLayoutSeparate: true } }
    startupObserver.onStoreChange(
      { ...enabledBefore, activeGroupIdByWorktree: { [WS]: 'cur-1', 'local-ws': 'other-g' } },
      enabledBefore
    )
    const projectedOnStartup = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      enabledBefore,
      firstSnapshot,
      emptyView()
    )
    expect(projectedOnStartup.layout.groupLayout).toEqual(staleTreeA)
  })
})
