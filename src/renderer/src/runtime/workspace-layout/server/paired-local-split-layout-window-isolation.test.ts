import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY, workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import type { DesktopLayoutView } from '#shared/workspace-layout/persistence/workspace-layout-beside'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import {
  capturePairedLocalSplitLayoutFromState,
  handleRemovedPairedLocalSplitWorkspace,
  pairedLocalSplitLayoutStore,
  projectPairedServerLayoutWithLocalSplits,
  resetPairedLocalSplitLayoutStateForTests
} from './paired-local-split-layout-controller'
import {
  peekPairedLocalPendingSplitGroups,
  peekPairedLocalPendingTabGroups,
  recordPairedLocalPendingSplitGroup,
  recordPairedLocalPendingTabGroup,
  setPairedLocalSplitLayoutHostSupported
} from './paired-local-split-layout-pending'

const ENV = 'env-paired-1'
const HOST = toRuntimeExecutionHostId(ENV)
const WS = 'repo-1::/Users/dev/app'

beforeEach(() => {
  setPairedLocalSplitLayoutHostSupported(ENV, true)
})

afterEach(() => {
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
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

function makeLayout(
  groups: { id: string; tabIds: string[] }[],
  groupLayout?: TabGroupLayoutNode,
  filesInOtherWindows?: string[]
): PublishedWorkspaceLayout {
  return {
    worktreeId: WS,
    groups,
    ...(groupLayout ? { groupLayout } : {}),
    tabs: groups.flatMap((group) =>
      group.tabIds.map((id, index) => ({
        id,
        kind: 'editor',
        entityId: `${id}.ts`,
        executionHostId: HOST,
        createdAt: 100 + index,
        customTitle: null,
        color: null
      }))
    ),
    editorFiles: [],
    browserTabs: [],
    ...(filesInOtherWindows !== undefined ? { filesInOtherWindows } : {})
  }
}

describe('paired local split layout multi-window isolation and transfer safety', () => {
  it('does not let a non-owning partial window overwrite shared saved splits when projecting or capturing', () => {
    const splitTree: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.4,
      first: { type: 'leaf', groupId: 'G1' },
      second: { type: 'leaf', groupId: 'G2' }
    }
    // Window A saved local split G1[a], G2[b, c].
    pairedLocalSplitLayoutStore.set(HOST, WS, {
      groups: [
        { id: 'G1', tabIds: ['a'], activeTabId: 'a', recentTabIds: ['a'] },
        { id: 'G2', tabIds: ['b', 'c'], activeTabId: 'b', recentTabIds: ['b'] }
      ],
      groupLayout: splitTree,
      activeGroupId: 'G1',
      updatedAt: 100
    })

    // Simulate secondary/tab Window B that does NOT own WS receiving partial frame [c].
    const identity = workspaceIdentityOf(HOST, WS)
    setWindowOwnershipSnapshot(
      {
        claims: [],
        ownerByWorkspace: { [identity]: 'other-owner-window' }
      },
      { hydrated: true }
    )

    const partialFrameB = makeLayout([{ id: 'r-tab-win', tabIds: ['c'] }], undefined, [
      'a.ts',
      'b.ts'
    ])
    const projectedB = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      {
        settings: { keepPairedSplitLayoutSeparate: true },
        groupsByWorktree: {
          [WS]: [{ id: 'r-tab-win', worktreeId: WS, activeTabId: 'c', tabOrder: ['c'] }]
        },
        activeGroupIdByWorktree: { [WS]: 'r-tab-win' }
      },
      partialFrameB,
      emptyView()
    )
    expect(projectedB.layout.groups).toEqual([{ id: 'r-tab-win', tabIds: ['c'] }])

    // Local capture inside non-owning/tab Window B must also NOT overwrite shared storage.
    capturePairedLocalSplitLayoutFromState(ENV, WS, {
      groupsByWorktree: {
        [WS]: [{ id: 'r-tab-win', worktreeId: WS, activeTabId: 'c', tabOrder: ['c'] }]
      },
      layoutByWorktree: { [WS]: { type: 'leaf', groupId: 'r-tab-win' } },
      activeGroupIdByWorktree: { [WS]: 'r-tab-win' }
    })

    // Shared saved layout must still retain Window A's full split G1[a], G2[b, c]!
    const savedAfterB = pairedLocalSplitLayoutStore.get(HOST, WS)
    expect(savedAfterB?.groups.map((g) => ({ id: g.id, tabIds: g.tabIds }))).toEqual([
      { id: 'G1', tabIds: ['a'] },
      { id: 'G2', tabIds: ['b', 'c'] }
    ])

    // Owning Window A receives partial frame [a, b] while c is popped out: keeps G1[a] and G2[b]!
    setWindowOwnershipSnapshot(
      {
        claims: [],
        ownerByWorkspace: { [identity]: MAIN_WINDOW_KEY }
      },
      { hydrated: true }
    )
    const partialFrameA = makeLayout([{ id: 'r-main', tabIds: ['a', 'b'] }], undefined, ['c.ts'])
    const projectedA = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      {
        settings: { keepPairedSplitLayoutSeparate: true },
        groupsByWorktree: {
          [WS]: [
            { id: 'G1', worktreeId: WS, activeTabId: 'a', tabOrder: ['a'] },
            { id: 'G2', worktreeId: WS, activeTabId: 'b', tabOrder: ['b', 'c'] }
          ]
        },
        activeGroupIdByWorktree: { [WS]: 'G1' }
      },
      partialFrameA,
      emptyView()
    )
    expect(projectedA.layout.groups).toEqual([
      { id: 'G1', tabIds: ['a'] },
      { id: 'G2', tabIds: ['b'] }
    ])
    expect(projectedA.layout.groupLayout).toEqual(splitTree)
    // Owning Window A also preserves c's group assignment in storage while c is merely popped out.
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groups.map((g) => g.tabIds)).toEqual([
      ['a'],
      ['b', 'c']
    ])
  })

  it('preserves saved layout on window ownership transfer removed frame while deleting on genuine server removal', () => {
    pairedLocalSplitLayoutStore.set(HOST, WS, {
      groups: [
        { id: 'G1', tabIds: ['a'], activeTabId: 'a', recentTabIds: ['a'] },
        { id: 'G2', tabIds: ['b'], activeTabId: 'b', recentTabIds: ['b'] }
      ],
      groupLayout: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.35,
        first: { type: 'leaf', groupId: 'G1' },
        second: { type: 'leaf', groupId: 'G2' }
      },
      activeGroupId: 'G1',
      updatedAt: 100
    })
    recordPairedLocalPendingTabGroup(ENV, WS, 'pending-tab', 'G2')
    recordPairedLocalPendingSplitGroup(ENV, WS, 'pending-split')
    expect(peekPairedLocalPendingTabGroups(ENV, WS)?.get('pending-tab')?.groupId).toBe('G2')
    expect(peekPairedLocalPendingSplitGroups(ENV, WS)?.has('pending-split')).toBe(true)

    // Window ownership transfer clears in-memory pending state ONLY; shared saved splits stay intact for Window B.
    handleRemovedPairedLocalSplitWorkspace(ENV, WS, 'window-transfer')
    expect(peekPairedLocalPendingTabGroups(ENV, WS)).toBeUndefined()
    expect(peekPairedLocalPendingSplitGroups(ENV, WS)).toBeUndefined()
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groups.map((g) => g.id)).toEqual(['G1', 'G2'])

    // Genuine server deletion (no window-transfer reason) deletes the saved layout from shared storage.
    handleRemovedPairedLocalSplitWorkspace(ENV, WS)
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)).toBeNull()
  })

  it('skips shared saved layout in a detached tab window even before ownership snapshot hydrates', () => {
    const splitTree: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', groupId: 'G1' },
      second: { type: 'leaf', groupId: 'G2' }
    }
    pairedLocalSplitLayoutStore.set(HOST, WS, {
      groups: [
        { id: 'G1', tabIds: ['a'], activeTabId: 'a', recentTabIds: ['a'] },
        { id: 'G2', tabIds: ['b', 'c'], activeTabId: 'b', recentTabIds: ['b'] }
      ],
      groupLayout: splitTree,
      activeGroupId: 'G1',
      updatedAt: 100
    })

    const previousWindow = globalThis.window
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { api: { ownership: { windowKey: 'tab-win-1', windowKind: 'tab' } } }
    })
    try {
      const partialFrame = makeLayout([{ id: 'tab-win-g', tabIds: ['c'] }])
      const projected = projectPairedServerLayoutWithLocalSplits(
        ENV,
        WS,
        {
          settings: { keepPairedSplitLayoutSeparate: true },
          groupsByWorktree: {
            [WS]: [{ id: 'tab-win-g', worktreeId: WS, activeTabId: 'c', tabOrder: ['c'] }]
          },
          activeGroupIdByWorktree: { [WS]: 'tab-win-g' }
        },
        partialFrame,
        emptyView()
      )
      expect(projected.layout.groups).toEqual([{ id: 'tab-win-g', tabIds: ['c'] }])
      capturePairedLocalSplitLayoutFromState(ENV, WS, {
        groupsByWorktree: {
          [WS]: [{ id: 'tab-win-g', worktreeId: WS, activeTabId: 'c', tabOrder: ['c'] }]
        },
        activeGroupIdByWorktree: { [WS]: 'tab-win-g' }
      })
      // Even a removed frame without transfer reason in a tab window must not delete Window A's saved layout.
      handleRemovedPairedLocalSplitWorkspace(ENV, WS)
      expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groups.map((g) => g.id)).toEqual([
        'G1',
        'G2'
      ])
    } finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: previousWindow
      })
    }
  })
})
