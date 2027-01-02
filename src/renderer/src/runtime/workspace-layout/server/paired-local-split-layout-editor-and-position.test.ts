import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { LayoutApplyParams } from '#shared/rpc-contract/workspace-layout/workspace-layout-params'
import { openEditorTab } from '#shared/workspace-layout/commands/workspace-layout-content-commands'
import type { DesktopLayoutView } from '#shared/workspace-layout/persistence/workspace-layout-beside'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { Tab, TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import type { LayoutContext } from '#shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '#shared/workspace-layout/workspace-layout-model'
import { provideServerLayoutApplyRoutes } from './server-layout-apply-routes'
import { serverLayoutApplyFor } from './server-layout-apply'
import {
  applyPairedLocalTabTargetAfterReply,
  pairedLocalSplitLayoutStore,
  projectPairedServerLayoutWithLocalSplits,
  resetPairedLocalSplitLayoutStateForTests
} from './paired-local-split-layout-controller'
import { setPairedLocalSplitLayoutHostSupported } from './paired-local-split-layout-pending'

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

const LAYOUT_CTX: LayoutContext = {
  mintId: () => 'minted-tab',
  mintLeafId: () => 'minted-leaf',
  now: () => 500
}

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

function makeEditorTab(
  id: string,
  entityId: string,
  groupId: string,
  opts?: { isPreview?: boolean; isPinned?: boolean }
): Tab {
  return {
    id,
    entityId,
    worktreeId: WS,
    groupId,
    contentType: 'editor',
    label: entityId,
    createdAt: 100,
    sortOrder: 0,
    customLabel: null,
    color: null,
    ...(opts?.isPreview ? { isPreview: true } : {}),
    ...(opts?.isPinned ? { isPinned: true } : {})
  }
}

describe('separate-layout editor lifecycle and requested tab position', () => {
  it('preserves group-specific preview replacement and same-file reuse against real host openEditorTab', () => {
    const hostModel: WorkspaceLayoutModel = {
      hostId: HOST,
      records: {},
      legacy: { terminalRowOwners: {} },
      workspaces: {
        [WS]: {
          worktreeId: WS,
          groups: [{ id: 'r1', tabOrder: ['preview-a', 'preview-b', 'tab-f-a'] }],
          groupLayout: { type: 'leaf', groupId: 'r1' },
          tabs: [
            {
              id: 'preview-a',
              kind: 'editor',
              entityId: 'file-a',
              createdAt: 10,
              customTitle: null,
              color: null,
              isPreview: true
            },
            {
              id: 'preview-b',
              kind: 'editor',
              entityId: 'file-b',
              createdAt: 20,
              customTitle: null,
              color: null,
              isPreview: true
            },
            {
              id: 'tab-f-a',
              kind: 'editor',
              entityId: 'file-f',
              createdAt: 30,
              customTitle: null,
              color: null,
              isPreview: true
            }
          ]
        }
      }
    }
    const serverPublished: PublishedWorkspaceLayout = {
      worktreeId: WS,
      groups: [{ id: 'r1', tabIds: ['preview-a', 'preview-b', 'tab-f-a'] }],
      groupLayout: { type: 'leaf', groupId: 'r1' },
      tabs: [
        {
          id: 'preview-a',
          kind: 'editor',
          entityId: 'file-a',
          executionHostId: HOST,
          createdAt: 10,
          customTitle: null,
          color: null,
          isPreview: true
        },
        {
          id: 'preview-b',
          kind: 'editor',
          entityId: 'file-b',
          executionHostId: HOST,
          createdAt: 20,
          customTitle: null,
          color: null,
          isPreview: true
        },
        {
          id: 'tab-f-a',
          kind: 'editor',
          entityId: 'file-f',
          executionHostId: HOST,
          createdAt: 30,
          customTitle: null,
          color: null,
          isPreview: true
        }
      ],
      editorFiles: [],
      browserTabs: []
    }
    cleanups.push(
      provideServerLayoutApplyRoutes(ENV, () => ({
        environmentId: ENV,
        serverTabId: (id) => id,
        desktopTabId: (id) => id,
        redraw: () => {},
        serverLayout: () => serverPublished
      }))
    )

    const drawn = {
      settings: { activeRuntimeEnvironmentId: null, keepPairedSplitLayoutSeparate: true },
      groupsByWorktree: {
        [WS]: [
          {
            id: 'local-A',
            worktreeId: WS,
            activeTabId: 'preview-a',
            tabOrder: ['preview-a', 'tab-f-a']
          },
          { id: 'local-B', worktreeId: WS, activeTabId: 'preview-b', tabOrder: ['preview-b'] }
        ]
      },
      unifiedTabsByWorktree: {
        [WS]: [
          makeEditorTab('preview-a', 'file-a', 'local-A', { isPreview: true }),
          makeEditorTab('tab-f-a', 'file-f', 'local-A', { isPreview: true }),
          makeEditorTab('preview-b', 'file-b', 'local-B', { isPreview: true })
        ]
      },
      activeGroupIdByWorktree: { [WS]: 'local-B' }
    }

    // 1) Opening preview file-c in local-B replaces preview-b and preserves preview-a.
    const routedPreview = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openEditorTab',
        tabId: 'tab-c',
        fileId: 'file-c',
        contentType: 'editor',
        groupId: 'local-B',
        preview: true
      },
      drawn
    )
    expect(routedPreview?.command.type).toBe('openEditorTab')
    if (routedPreview?.command.type !== 'openEditorTab') {
      return
    }
    expect(
      LayoutApplyParams.safeParse({ command: { ...routedPreview.command, workspace: WS } }).success
    ).toBe(true)
    const afterPreview = openEditorTab(
      hostModel,
      { ...routedPreview.command, workspace: WS },
      LAYOUT_CTX
    )
    expect(afterPreview.ok).toBe(true)
    if (!afterPreview.ok) {
      return
    }
    const tabsAfterPreview = afterPreview.model.workspaces[WS]!.tabs
    expect(tabsAfterPreview.some((tab) => tab.id === 'preview-a')).toBe(true)
    expect(tabsAfterPreview.some((tab) => tab.id === 'preview-b')).toBe(false)
    expect(tabsAfterPreview.find((tab) => tab.id === 'tab-c')?.isPreview).toBe(true)

    // 2) Opening preview file-d in local-B when local-B has NO preview preserves preview-a.
    const drawnNoPreviewInB = {
      ...drawn,
      groupsByWorktree: {
        [WS]: [
          drawn.groupsByWorktree[WS][0]!,
          { id: 'local-B', worktreeId: WS, activeTabId: 'regular-b', tabOrder: ['regular-b'] }
        ]
      },
      unifiedTabsByWorktree: {
        [WS]: [
          makeEditorTab('preview-a', 'file-a', 'local-A', { isPreview: true }),
          makeEditorTab('tab-f-a', 'file-f', 'local-A', { isPreview: true }),
          makeEditorTab('regular-b', 'file-r', 'local-B')
        ]
      }
    }
    const routedNoPreview = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openEditorTab',
        tabId: 'tab-d',
        fileId: 'file-d',
        contentType: 'editor',
        groupId: 'local-B',
        preview: true
      },
      drawnNoPreviewInB
    )
    expect(routedNoPreview?.command.type).toBe('openEditorTab')
    if (routedNoPreview?.command.type !== 'openEditorTab') {
      return
    }
    const afterNoPreview = openEditorTab(
      hostModel,
      { ...routedNoPreview.command, workspace: WS },
      LAYOUT_CTX
    )
    expect(afterNoPreview.ok).toBe(true)
    if (!afterNoPreview.ok) {
      return
    }
    expect(afterNoPreview.model.workspaces[WS]!.tabs.some((tab) => tab.id === 'preview-a')).toBe(
      true
    )
    expect(
      afterNoPreview.model.workspaces[WS]!.tabs.find((tab) => tab.id === 'tab-d')?.isPreview
    ).toBe(true)

    // 3) Opening existing file-f in local-B creates tab-f-b instead of reusing tab-f-a from local-A.
    const routedOpenInB = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openEditorTab',
        tabId: 'tab-f-b',
        fileId: 'file-f',
        contentType: 'editor',
        groupId: 'local-B'
      },
      drawn
    )
    expect(routedOpenInB?.command.type).toBe('openEditorTab')
    if (routedOpenInB?.command.type !== 'openEditorTab') {
      return
    }
    const afterOpenInB = openEditorTab(
      hostModel,
      { ...routedOpenInB.command, workspace: WS },
      LAYOUT_CTX
    )
    expect(afterOpenInB.ok).toBe(true)
    if (!afterOpenInB.ok) {
      return
    }
    expect(afterOpenInB.result.tabId).toBe('tab-f-b')
    expect(afterOpenInB.model.workspaces[WS]!.tabs.some((tab) => tab.id === 'tab-f-a')).toBe(true)
    expect(afterOpenInB.model.workspaces[WS]!.tabs.some((tab) => tab.id === 'tab-f-b')).toBe(true)

    // 4) Opening existing file-f in local-A (non-preview) reuses tab-f-a and promotes it.
    const routedOpenInA = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openEditorTab',
        tabId: 'tab-f-dup',
        fileId: 'file-f',
        contentType: 'editor',
        groupId: 'local-A'
      },
      drawn
    )
    expect(routedOpenInA?.command.type).toBe('openEditorTab')
    if (routedOpenInA?.command.type !== 'openEditorTab') {
      return
    }
    const afterOpenInA = openEditorTab(
      hostModel,
      { ...routedOpenInA.command, workspace: WS },
      LAYOUT_CTX
    )
    expect(afterOpenInA.ok).toBe(true)
    if (!afterOpenInA.ok) {
      return
    }
    expect(afterOpenInA.result.tabId).toBe('tab-f-a')
    expect(
      afterOpenInA.model.workspaces[WS]!.tabs.find((tab) => tab.id === 'tab-f-a')?.isPreview
    ).toBeUndefined()
  })

  it('preserves requested afterTabId and index in local placement across browser, editor, room, moveTabToWorkspace, and terminal creates', () => {
    const DEST = 'repo-1::/Users/dev/dest'
    const serverBase = makeServerLayout([{ id: 'r1', tabIds: ['a', 'b'] }], {
      type: 'leaf',
      groupId: 'r1'
    })
    cleanups.push(
      provideServerLayoutApplyRoutes(ENV, (worktreeId) => ({
        environmentId: ENV,
        serverTabId: (id) => id,
        desktopTabId: (id) => id,
        redraw: () => {},
        movesTabsToWorkspaces: true,
        serverLayout: () => ({ ...serverBase, worktreeId })
      }))
    )

    const seedLocal = (ws: string) => {
      pairedLocalSplitLayoutStore.set(HOST, ws, {
        groups: [{ id: 'g1', tabIds: ['a', 'b'], activeTabId: 'a', recentTabIds: ['a'] }],
        groupLayout: { type: 'leaf', groupId: 'g1' },
        activeGroupId: 'g1',
        updatedAt: 100
      })
    }
    const separateSettings = {
      activeRuntimeEnvironmentId: null,
      keepPairedSplitLayoutSeparate: true
    }

    // openBrowserTab with afterTabId: 'a' -> [a, n-browser, b]
    seedLocal(WS)
    const browserRouted = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openBrowserTab',
        tabId: 'n-browser',
        browserTabId: 'n-browser',
        pageId: 'p-1',
        profileId: null,
        sessionPartition: null,
        groupId: 'g1',
        afterTabId: 'a',
        clientHost: { browserHostClientId: 'c1', desktopOnly: true, savedAt: 1 }
      },
      { settings: separateSettings }
    )
    expect(
      browserRouted?.command.type === 'openBrowserTab' && browserRouted.command.afterTabId
    ).toBeUndefined()
    const projectedBrowser = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      {
        settings: separateSettings,
        groupsByWorktree: {
          [WS]: [{ id: 'g1', worktreeId: WS, activeTabId: 'a', tabOrder: ['a', 'b'] }]
        },
        activeGroupIdByWorktree: { [WS]: 'g1' }
      },
      makeServerLayout([{ id: 'r1', tabIds: ['a', 'b', 'n-browser'] }], {
        type: 'leaf',
        groupId: 'r1'
      }),
      emptyView()
    )
    expect(projectedBrowser.layout.groups[0]?.tabIds).toEqual(['a', 'n-browser', 'b'])

    // openEditorTab with index: 1 -> [a, n-editor, b]
    seedLocal(WS)
    const editorRouted = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openEditorTab',
        tabId: 'n-editor',
        fileId: 'file-n',
        contentType: 'editor',
        groupId: 'g1',
        index: 1
      },
      { settings: separateSettings }
    )
    expect(
      editorRouted?.command.type === 'openEditorTab' && editorRouted.command.index
    ).toBeUndefined()
    const projectedEditor = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      {
        settings: separateSettings,
        groupsByWorktree: {
          [WS]: [{ id: 'g1', worktreeId: WS, activeTabId: 'a', tabOrder: ['a', 'b'] }]
        },
        activeGroupIdByWorktree: { [WS]: 'g1' }
      },
      makeServerLayout([{ id: 'r1', tabIds: ['a', 'b', 'n-editor'] }], {
        type: 'leaf',
        groupId: 'r1'
      }),
      emptyView()
    )
    expect(projectedEditor.layout.groups[0]?.tabIds).toEqual(['a', 'n-editor', 'b'])

    // openRoomTab with afterTabId: 'a' -> [a, n-room, b]
    seedLocal(WS)
    serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openRoomTab',
        tabId: 'n-room',
        botGroupId: 'bot-1',
        groupId: 'g1',
        afterTabId: 'a'
      },
      { settings: separateSettings }
    )
    const projectedRoom = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      {
        settings: separateSettings,
        groupsByWorktree: {
          [WS]: [{ id: 'g1', worktreeId: WS, activeTabId: 'a', tabOrder: ['a', 'b'] }]
        },
        activeGroupIdByWorktree: { [WS]: 'g1' }
      },
      makeServerLayout([{ id: 'r1', tabIds: ['a', 'b', 'n-room'] }], {
        type: 'leaf',
        groupId: 'r1'
      }),
      emptyView()
    )
    expect(projectedRoom.layout.groups[0]?.tabIds).toEqual(['a', 'n-room', 'b'])

    // moveTabToWorkspace with multiple tabs [t1, t2] and afterTabId: 'a' -> [a, t1, t2, b]
    seedLocal(DEST)
    const movedRouted = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'moveTabToWorkspace',
        toWorkspace: DEST,
        tabs: [
          { tabId: 'a', newTabId: 't1', newEntityId: 'e1' },
          { tabId: 'b', newTabId: 't2', newEntityId: 'e2' }
        ],
        groupId: 'g1',
        afterTabId: 'a'
      },
      { settings: separateSettings }
    )
    expect(
      movedRouted?.command.type === 'moveTabToWorkspace' && movedRouted.command.afterTabId
    ).toBeUndefined()
    const projectedMove = projectPairedServerLayoutWithLocalSplits(
      ENV,
      DEST,
      {
        settings: separateSettings,
        groupsByWorktree: {
          [DEST]: [{ id: 'g1', worktreeId: DEST, activeTabId: 'a', tabOrder: ['a', 'b'] }]
        },
        activeGroupIdByWorktree: { [DEST]: 'g1' }
      },
      { ...makeServerLayout([{ id: 'r1', tabIds: ['a', 'b', 't1', 't2'] }]), worktreeId: DEST },
      emptyView()
    )
    expect(projectedMove.layout.groups[0]?.tabIds).toEqual(['a', 't1', 't2', 'b'])

    // Terminal creation via applyPairedLocalTabTargetAfterReply with afterTabId: 'a' (after-frame).
    pairedLocalSplitLayoutStore.set(HOST, WS, {
      groups: [
        { id: 'g1', tabIds: ['a', 'b', 'term-after'], activeTabId: 'a', recentTabIds: ['a'] }
      ],
      groupLayout: { type: 'leaf', groupId: 'g1' },
      activeGroupId: 'g1',
      updatedAt: 100
    })
    const moveCalls: { tabId: string; groupId: string; index?: number }[] = []
    applyPairedLocalTabTargetAfterReply({
      environmentId: ENV,
      worktreeId: WS,
      tabId: 'term-after',
      afterTabId: 'a',
      activate: false,
      moveLocalTabToGroup: (tabId, groupId, index) => {
        moveCalls.push({ tabId, groupId, index })
        return true
      }
    })
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groups[0]?.tabIds).toEqual([
      'a',
      'term-after',
      'b'
    ])
    expect(moveCalls).toEqual([{ tabId: 'term-after', groupId: 'g1', index: 1 }])

    // Terminal creation before-frame (tab not yet projected) with afterTabId: 'a'.
    seedLocal(WS)
    const relocatedPending = applyPairedLocalTabTargetAfterReply({
      environmentId: ENV,
      worktreeId: WS,
      tabId: 'term-before',
      afterTabId: 'a',
      activate: false
    })
    expect(relocatedPending).toBe(false)
    const projectedTerm = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      {
        settings: separateSettings,
        groupsByWorktree: {
          [WS]: [{ id: 'g1', worktreeId: WS, activeTabId: 'a', tabOrder: ['a', 'b'] }]
        },
        activeGroupIdByWorktree: { [WS]: 'g1' }
      },
      makeServerLayout([{ id: 'r1', tabIds: ['a', 'b', 'term-before'] }], {
        type: 'leaf',
        groupId: 'r1'
      }),
      emptyView()
    )
    expect(projectedTerm.layout.groups[0]?.tabIds).toEqual(['a', 'term-before', 'b'])
  })
})
