import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { DesktopLayoutView } from '#shared/workspace-layout/persistence/workspace-layout-beside'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { TabGroup, TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import { provideServerLayoutApplyRoutes } from './server-layout-apply-routes'
import { handleServerLayoutReply, serverLayoutApplyFor } from './server-layout-apply'
import {
  pairedLocalSplitLayoutStore,
  projectPairedServerLayoutWithLocalSplits,
  resetPairedLocalSplitLayoutStateForTests
} from './paired-local-split-layout-controller'
import {
  peekPairedLocalPendingTabGroups,
  setPairedLocalSplitLayoutHostSupported
} from './paired-local-split-layout-pending'

const ENV = 'env-paired-1'
const HOST = toRuntimeExecutionHostId(ENV)
const WS = 'repo-1::/Users/dev/app'
const cleanups: (() => void)[] = []

beforeEach(() => {
  setPairedLocalSplitLayoutHostSupported(ENV, true)
})

afterEach(() => {
  for (const stop of cleanups.splice(0)) {
    stop()
  }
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
        kind: 'browser',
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

describe('separate-layout side-split tab opens and refusal rollback', () => {
  it('creates the local split before stripping split from openBrowserTab and lands arriving tab in the new split', () => {
    const serverBefore = makeServerLayout([{ id: 'r1', tabIds: ['t1'] }], {
      type: 'leaf',
      groupId: 'r1'
    })
    const localGroups: TabGroup[] = [
      { id: 'local-g1', worktreeId: WS, activeTabId: 't1', tabOrder: ['t1'] }
    ]
    pairedLocalSplitLayoutStore.set(HOST, WS, {
      groups: [{ id: 'local-g1', tabIds: ['t1'], activeTabId: 't1', recentTabIds: ['t1'] }],
      groupLayout: { type: 'leaf', groupId: 'local-g1' },
      activeGroupId: 'local-g1',
      updatedAt: 100
    })

    const createdCalls: { groupId: string; besideGroupId: string; direction: string }[] = []
    const closedCalls: string[] = []
    cleanups.push(
      provideServerLayoutApplyRoutes(ENV, () => ({
        environmentId: ENV,
        serverTabId: (id) => id,
        desktopTabId: (id) => id,
        redraw: () => {},
        serverLayout: () => serverBefore,
        createLocalSplitGroup: (groupId, besideGroupId, direction) => {
          createdCalls.push({ groupId, besideGroupId, direction })
          localGroups.push({ id: groupId, worktreeId: WS, activeTabId: null, tabOrder: [] })
          return true
        },
        closeLocalEmptyGroup: (groupId) => {
          closedCalls.push(groupId)
          return true
        }
      }))
    )

    const applied = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openBrowserTab',
        tabId: 'browser-side',
        browserTabId: 'browser-side',
        pageId: 'page-side',
        profileId: null,
        sessionPartition: null,
        groupId: 'local-side-group',
        split: { besideGroupId: 'local-g1', direction: 'right' },
        clientHost: { browserHostClientId: 'client-1', desktopOnly: true, savedAt: 1 }
      },
      {
        settings: { activeRuntimeEnvironmentId: null, keepPairedSplitLayoutSeparate: true },
        groupsByWorktree: { [WS]: localGroups }
      }
    )

    expect(applied).not.toBeNull()
    expect(applied?.command.type).toBe('openBrowserTab')
    if (applied?.command.type === 'openBrowserTab') {
      expect(applied.command.groupId).toBeUndefined()
      expect(applied.command.split).toBeUndefined()
    }
    expect(createdCalls).toEqual([
      { groupId: 'local-side-group', besideGroupId: 'local-g1', direction: 'right' }
    ])
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groups.map((g) => g.id)).toEqual([
      'local-g1',
      'local-side-group'
    ])
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groupLayout).toEqual({
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', groupId: 'local-g1' },
      second: { type: 'leaf', groupId: 'local-side-group' }
    })

    // Intervening frame omitting browser-side keeps the pending empty split group alive.
    const intervening = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      {
        settings: { keepPairedSplitLayoutSeparate: true },
        groupsByWorktree: { [WS]: localGroups },
        activeGroupIdByWorktree: { [WS]: 'local-g1' }
      },
      serverBefore,
      emptyView()
    )
    expect(intervening.layout.groups.map((g) => g.id)).toEqual(['local-g1', 'local-side-group'])

    // When the server frame arrives with browser-side, it lands inside local-side-group!
    const serverAfter = makeServerLayout([{ id: 'r1', tabIds: ['t1', 'browser-side'] }], {
      type: 'leaf',
      groupId: 'r1'
    })
    const projected = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      {
        settings: { keepPairedSplitLayoutSeparate: true },
        groupsByWorktree: { [WS]: localGroups },
        activeGroupIdByWorktree: { [WS]: 'local-g1' }
      },
      serverAfter,
      emptyView()
    )
    expect(projected.layout.groups).toEqual([
      { id: 'local-g1', tabIds: ['t1'] },
      { id: 'local-side-group', tabIds: ['browser-side'] }
    ])
    expect(closedCalls).toEqual([])
  })

  it('rolls back a newly created empty local split on refusal without removing pre-existing groups', () => {
    const serverBefore = makeServerLayout([{ id: 'r1', tabIds: ['t1'] }], {
      type: 'leaf',
      groupId: 'r1'
    })
    const localGroups: TabGroup[] = [
      { id: 'local-g1', worktreeId: WS, activeTabId: 't1', tabOrder: ['t1'] }
    ]
    pairedLocalSplitLayoutStore.set(HOST, WS, {
      groups: [{ id: 'local-g1', tabIds: ['t1'], activeTabId: 't1', recentTabIds: ['t1'] }],
      groupLayout: { type: 'leaf', groupId: 'local-g1' },
      activeGroupId: 'local-g1',
      updatedAt: 100
    })

    const closedCalls: string[] = []
    let redraws = 0
    cleanups.push(
      provideServerLayoutApplyRoutes(ENV, () => ({
        environmentId: ENV,
        serverTabId: (id) => id,
        desktopTabId: (id) => id,
        redraw: () => {
          redraws += 1
        },
        serverLayout: () => serverBefore,
        createLocalSplitGroup: (groupId) => {
          localGroups.push({ id: groupId, worktreeId: WS, activeTabId: null, tabOrder: [] })
          return true
        },
        closeLocalEmptyGroup: (groupId) => {
          closedCalls.push(groupId)
          const idx = localGroups.findIndex((g) => g.id === groupId && g.tabOrder.length === 0)
          if (idx !== -1) {
            localGroups.splice(idx, 1)
            return true
          }
          return false
        }
      }))
    )

    const applied = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openEditorTab',
        tabId: 'editor-side',
        fileId: 'file-1',
        contentType: 'editor',
        groupId: 'local-editor-split',
        split: { besideGroupId: 'local-g1', direction: 'down' }
      },
      {
        settings: { activeRuntimeEnvironmentId: null, keepPairedSplitLayoutSeparate: true },
        groupsByWorktree: { [WS]: localGroups }
      }
    )
    expect(applied).not.toBeNull()
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groups.map((g) => g.id)).toEqual([
      'local-g1',
      'local-editor-split'
    ])

    // Server refuses -> newly created empty local split is rolled back and pending entry cleared.
    handleServerLayoutReply(
      applied!,
      'openEditorTab',
      { ok: false, code: 'other_partition' },
      { apply: () => {}, asToday: () => {}, refused: () => {} }
    )
    expect(closedCalls).toEqual(['local-editor-split'])
    expect(redraws).toBe(1)
    expect(peekPairedLocalPendingTabGroups(ENV, WS)?.get('editor-side')).toBeUndefined()
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groups.map((g) => g.id)).toEqual(['local-g1'])
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groupLayout).toEqual({
      type: 'leaf',
      groupId: 'local-g1'
    })

    // Pre-existing group carrying split metadata (e.g. window-only empty group) is NOT removed on refusal.
    localGroups.push({ id: 'pre-existing-empty', worktreeId: WS, activeTabId: null, tabOrder: [] })
    pairedLocalSplitLayoutStore.set(HOST, WS, {
      groups: [
        { id: 'local-g1', tabIds: ['t1'], activeTabId: 't1', recentTabIds: ['t1'] },
        { id: 'pre-existing-empty', tabIds: [], activeTabId: null, recentTabIds: [] }
      ],
      groupLayout: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'local-g1' },
        second: { type: 'leaf', groupId: 'pre-existing-empty' }
      },
      activeGroupId: 'local-g1',
      updatedAt: 200
    })
    const existingApplied = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openRoomTab',
        tabId: 'room-1',
        botGroupId: 'bot-1',
        groupId: 'pre-existing-empty',
        split: { besideGroupId: 'local-g1', direction: 'right' }
      },
      {
        settings: { activeRuntimeEnvironmentId: null, keepPairedSplitLayoutSeparate: true },
        groupsByWorktree: { [WS]: localGroups }
      }
    )
    handleServerLayoutReply(existingApplied!, 'openRoomTab', null, {
      apply: () => {},
      asToday: () => {},
      refused: () => {}
    })
    expect(closedCalls).toEqual(['local-editor-split'])
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groups.map((g) => g.id)).toEqual([
      'local-g1',
      'pre-existing-empty'
    ])
  })

  it('keeps a newly created split on refusal if another tab moved into it, and skips side effects when unrouted', () => {
    const serverBefore = makeServerLayout([{ id: 'r1', tabIds: ['t1'] }], {
      type: 'leaf',
      groupId: 'r1'
    })
    const localGroups: TabGroup[] = [
      { id: 'local-g1', worktreeId: WS, activeTabId: 't1', tabOrder: ['t1'] }
    ]
    pairedLocalSplitLayoutStore.set(HOST, WS, {
      groups: [{ id: 'local-g1', tabIds: ['t1'], activeTabId: 't1', recentTabIds: ['t1'] }],
      groupLayout: { type: 'leaf', groupId: 'local-g1' },
      activeGroupId: 'local-g1',
      updatedAt: 100
    })

    const createdCalls: string[] = []
    cleanups.push(
      provideServerLayoutApplyRoutes(ENV, () => ({
        environmentId: ENV,
        serverTabId: (id) => id,
        desktopTabId: (id) => id,
        redraw: () => {},
        serverLayout: () => serverBefore,
        createLocalSplitGroup: (groupId) => {
          createdCalls.push(groupId)
          localGroups.push({ id: groupId, worktreeId: WS, activeTabId: null, tabOrder: [] })
          return true
        },
        closeLocalEmptyGroup: (groupId) => {
          const idx = localGroups.findIndex((g) => g.id === groupId && g.tabOrder.length === 0)
          if (idx !== -1) {
            localGroups.splice(idx, 1)
            return true
          }
          return false
        }
      }))
    )

    // Unrouted server-hosted openBrowserTab (desktopOnly !== true) returns null with zero side effects.
    const unrouted = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openBrowserTab',
        tabId: 'server-hosted-browser',
        browserTabId: 'server-hosted-browser',
        pageId: 'page-server',
        profileId: null,
        sessionPartition: null,
        groupId: 'should-not-create',
        split: { besideGroupId: 'local-g1', direction: 'right' }
      },
      {
        settings: { activeRuntimeEnvironmentId: null, keepPairedSplitLayoutSeparate: true },
        groupsByWorktree: { [WS]: localGroups }
      }
    )
    expect(unrouted).toBeNull()
    expect(createdCalls).toEqual([])
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groups.map((g) => g.id)).toEqual(['local-g1'])

    // Routed open creates local-occupied-split; user moves an unrelated tab into it before refusal.
    const applied = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openEditorTab',
        tabId: 'editor-refused',
        fileId: 'file-2',
        contentType: 'editor',
        groupId: 'local-occupied-split',
        split: { besideGroupId: 'local-g1', direction: 'right' }
      },
      {
        settings: { activeRuntimeEnvironmentId: null, keepPairedSplitLayoutSeparate: true },
        groupsByWorktree: { [WS]: localGroups }
      }
    )
    expect(applied).not.toBeNull()
    const createdGroup = localGroups.find((g) => g.id === 'local-occupied-split')!
    createdGroup.tabOrder = ['other-tab']
    pairedLocalSplitLayoutStore.set(HOST, WS, {
      groups: [
        { id: 'local-g1', tabIds: ['t1'], activeTabId: 't1', recentTabIds: ['t1'] },
        {
          id: 'local-occupied-split',
          tabIds: ['other-tab'],
          activeTabId: 'other-tab',
          recentTabIds: ['other-tab']
        }
      ],
      groupLayout: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'local-g1' },
        second: { type: 'leaf', groupId: 'local-occupied-split' }
      },
      activeGroupId: 'local-g1',
      updatedAt: 300
    })

    handleServerLayoutReply(
      applied!,
      'openEditorTab',
      { ok: false, code: 'other_partition' },
      { apply: () => {}, asToday: () => {}, refused: () => {} }
    )
    expect(localGroups.map((g) => g.id)).toEqual(['local-g1', 'local-occupied-split'])
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groups.map((g) => g.id)).toEqual([
      'local-g1',
      'local-occupied-split'
    ])
  })

  it('creates a local split in destination workspace for cross-workspace moveTabToWorkspace splitSide and rolls back on refusal', () => {
    const DEST = 'repo-1::/Users/dev/dest'
    const srcServer = makeServerLayout([{ id: 'sr1', tabIds: ['tab-drag'] }], {
      type: 'leaf',
      groupId: 'sr1'
    })
    const destServer: PublishedWorkspaceLayout = {
      ...makeServerLayout([{ id: 'dr1', tabIds: ['d1'] }], { type: 'leaf', groupId: 'dr1' }),
      worktreeId: DEST
    }
    const destLocalGroups: TabGroup[] = [
      { id: 'dest-g1', worktreeId: DEST, activeTabId: 'd1', tabOrder: ['d1'] }
    ]
    pairedLocalSplitLayoutStore.set(HOST, DEST, {
      groups: [{ id: 'dest-g1', tabIds: ['d1'], activeTabId: 'd1', recentTabIds: ['d1'] }],
      groupLayout: { type: 'leaf', groupId: 'dest-g1' },
      activeGroupId: 'dest-g1',
      updatedAt: 100
    })

    const srcCreated: string[] = []
    const destCreated: { groupId: string; besideGroupId: string; direction: string }[] = []
    const destClosed: string[] = []
    let destRedraws = 0
    cleanups.push(
      provideServerLayoutApplyRoutes(ENV, (worktreeId) =>
        worktreeId === DEST
          ? {
              environmentId: ENV,
              serverTabId: (id) => id,
              desktopTabId: (id) => id,
              redraw: () => {
                destRedraws += 1
              },
              movesTabsToWorkspaces: true,
              serverLayout: () => destServer,
              createLocalSplitGroup: (groupId, besideGroupId, direction) => {
                destCreated.push({ groupId, besideGroupId, direction })
                destLocalGroups.push({
                  id: groupId,
                  worktreeId: DEST,
                  activeTabId: null,
                  tabOrder: []
                })
                return true
              },
              closeLocalEmptyGroup: (groupId) => {
                destClosed.push(groupId)
                const idx = destLocalGroups.findIndex(
                  (g) => g.id === groupId && g.tabOrder.length === 0
                )
                if (idx !== -1) {
                  destLocalGroups.splice(idx, 1)
                  return true
                }
                return false
              }
            }
          : {
              environmentId: ENV,
              serverTabId: (id) => id,
              desktopTabId: (id) => id,
              redraw: () => {},
              movesTabsToWorkspaces: true,
              serverLayout: () => srcServer,
              createLocalSplitGroup: (groupId) => {
                srcCreated.push(groupId)
                return true
              }
            }
      )
    )

    const applied = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'moveTabToWorkspace',
        toWorkspace: DEST,
        tabs: [{ tabId: 'tab-drag', newTabId: 'tab-drag', newEntityId: 'tab-drag' }],
        groupId: 'dest-g1',
        splitSide: 'left'
      },
      {
        settings: { activeRuntimeEnvironmentId: null, keepPairedSplitLayoutSeparate: true },
        groupsByWorktree: { [DEST]: destLocalGroups }
      }
    )

    expect(applied).not.toBeNull()
    expect(applied?.command.type).toBe('moveTabToWorkspace')
    if (applied?.command.type === 'moveTabToWorkspace') {
      expect(applied.command.groupId).toBeUndefined()
      expect(applied.command.splitSide).toBeUndefined()
    }
    expect(srcCreated).toEqual([])
    expect(destCreated).toHaveLength(1)
    const newGroupId = destCreated[0]!.groupId
    expect(destCreated[0]).toEqual({
      groupId: newGroupId,
      besideGroupId: 'dest-g1',
      direction: 'left'
    })
    expect(pairedLocalSplitLayoutStore.get(HOST, DEST)?.groupLayout).toEqual({
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', groupId: newGroupId },
      second: { type: 'leaf', groupId: 'dest-g1' }
    })

    // Frame arrival in destination workspace lands tab-drag into the newly created split group.
    const destAfterFrame: PublishedWorkspaceLayout = {
      ...makeServerLayout([{ id: 'dr1', tabIds: ['d1', 'tab-drag'] }], {
        type: 'leaf',
        groupId: 'dr1'
      }),
      worktreeId: DEST
    }
    const projected = projectPairedServerLayoutWithLocalSplits(
      ENV,
      DEST,
      {
        settings: { keepPairedSplitLayoutSeparate: true },
        groupsByWorktree: { [DEST]: destLocalGroups },
        activeGroupIdByWorktree: { [DEST]: 'dest-g1' }
      },
      destAfterFrame,
      emptyView()
    )
    expect(projected.layout.groups).toEqual([
      { id: 'dest-g1', tabIds: ['d1'] },
      { id: newGroupId, tabIds: ['tab-drag'] }
    ])

    // Refusal rollback on a second cross-workspace drop removes the newly created empty split in DEST.
    const secondApplied = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'moveTabToWorkspace',
        toWorkspace: DEST,
        tabs: [{ tabId: 'tab-drag', newTabId: 'tab-refused', newEntityId: 'tab-drag' }],
        groupId: 'dest-g1',
        splitSide: 'up'
      },
      {
        settings: { activeRuntimeEnvironmentId: null, keepPairedSplitLayoutSeparate: true },
        groupsByWorktree: { [DEST]: destLocalGroups }
      }
    )
    expect(destCreated).toHaveLength(2)
    const refusedGroupId = destCreated[1]!.groupId
    expect(destCreated[1]?.direction).toBe('up')
    handleServerLayoutReply(
      secondApplied!,
      'moveTabToWorkspace',
      { ok: false, code: 'other_partition' },
      { apply: () => {}, asToday: () => {}, refused: () => {} }
    )
    expect(destClosed).toEqual([refusedGroupId])
    expect(destRedraws).toBe(1)
    expect(pairedLocalSplitLayoutStore.get(HOST, DEST)?.groups.map((g) => g.id)).toEqual([
      'dest-g1',
      newGroupId
    ])
  })
})
