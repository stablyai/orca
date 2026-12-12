import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../shared/workspace-layout/layout-cache-oracle-diff'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../shared/window-ownership/window-group-claims'
import { leafIdsOf } from '../../../shared/workspace-layout/commands/workspace-layout-command-steps'
import {
  build,
  testContext,
  WS
} from '../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { emptyLayoutBeside } from '../../../shared/workspace-layout/invariants/workspace-layout-model-rules'
import { saveWorkspaceLayout } from '../../../shared/workspace-layout/persistence/workspace-layout-save'
import { loadWorkspaceLayoutWithoutReport } from '../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { WindowViewRecord } from '../../../shared/workspace-layout/persistence/window-view-record'
import { fenceWindowViewRecord } from './window-view-split-fence'
import { fenceWindowSessionEntriesPatch } from './window-view-entries-fence'
import {
  fenceWindowSessionPatch,
  fenceWindowSessionStateSave,
  type WorkspaceOwnerLookup
} from './window-view-save-fence'
import { projectWindowSessionForRead } from './window-view-session-read-projection'
import { createWindowSessionFencer } from './window-view-session-fencer'
import { windowViewSaveForMain } from '../../persistence/window-save-view'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'

beforeEach(() => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

/** A workspace split in two: main draws `a`'s group, a tab window draws `b`'s. */
function splitWorkspace() {
  // UUID ids, as main's live layout has: loading keeps them, so windows and main agree on group ids.
  let next = 0
  const context = {
    ...testContext(),
    mintId: () => `10000000-0000-4000-8000-${String(++next).padStart(12, '0')}`
  }
  const { model, results } = build(context, [
    { type: 'createTerminalTab', workspace: WS },
    { type: 'createTerminalTab', workspace: WS }
  ])
  const a = results[0]!.tabId!
  const b = results[1]!.tabId!
  const split = build(
    context,
    [
      {
        type: 'splitGroup',
        workspace: WS,
        tabId: b,
        besideGroupId: model.workspaces[WS]!.groups[0]!.id,
        direction: 'right'
      }
    ],
    model
  ).model
  const saved = saveWorkspaceLayout({ ...emptyLayoutBeside(), layout: split })
  const loaded = loadWorkspaceLayoutWithoutReport(
    LOCAL_EXECUTION_HOST_ID,
    saved,
    nameBasedLoadContext()
  )
  const workspace = loaded.layout.workspaces[WS]!
  const groupOf = (tabId: string) => workspace.groups.find((g) => g.tabOrder.includes(tabId))!.id
  const tab = (tabId: string) => workspace.tabs.find((entry) => entry.id === tabId)!
  const row = (tabId: string) => tab(tabId).entityId
  const leaf = (tabId: string) => {
    const found = tab(tabId)
    return found.kind === 'terminal' ? leafIdsOf(found)[0]! : ''
  }
  // Main already holds the tab window's selection in its group.
  const stored = saveWorkspaceLayout({
    ...loaded,
    desktopView: {
      ...loaded.desktopView,
      groups: { [WS]: { [groupOf(b)]: { activeTabId: b, recentTabIds: [b] } } }
    }
  })
  const mainView = loadWorkspaceLayoutWithoutReport(
    LOCAL_EXECUTION_HOST_ID,
    stored,
    nameBasedLoadContext()
  ).desktopView
  const mainPaneOf = (tabId: string) => mainView.panes[row(tabId)]
  const mainPane = mainPaneOf(a)
  /** Main's group entries other than `groupId`'s. */
  const mainGroupsBut = (groupId: string) =>
    Object.fromEntries(Object.entries(mainView.groups[WS] ?? {}).filter(([id]) => id !== groupId))
  const shareOf = (windowKey: string): WorkspaceShare => ({
    kind: 'groups',
    groupIds: new Set([groupOf(windowKey === MAIN_WINDOW_KEY ? a : b)])
  })
  return { a, b, groupOf, row, leaf, stored, shareOf, mainPane, mainPaneOf, mainGroupsBut }
}

describe('view-save fence in a split workspace (§3.3, J4)', () => {
  it('keeps each window to its own groups, tabs and panes, and the rest as main holds them', () => {
    const w = splitWorkspace()
    const record = (selection: string): WindowViewRecord => ({
      workspaces: [WS],
      groups: {
        [WS]: {
          [w.groupOf(w.a)]: { activeTabId: selection, recentTabIds: [] },
          [w.groupOf(w.b)]: { activeTabId: selection, recentTabIds: [] }
        }
      },
      panes: {
        [w.row(w.a)]: { activeLeafId: selection, expandedLeafId: null },
        [w.row(w.b)]: { activeLeafId: selection, expandedLeafId: null }
      }
    })
    const fence = (sender: string) =>
      fenceWindowViewRecord(
        w.stored,
        record(sender),
        LOCAL_EXECUTION_HOST_ID,
        sender,
        () => MAIN_WINDOW_KEY,
        true,
        (windowKey) => w.shareOf(windowKey)
      )

    // The tab window, which does not own the workspace, still saves its own group and pane.
    expect(fence('tab-window')).toEqual({
      workspaces: [WS],
      groups: {
        [WS]: {
          ...w.mainGroupsBut(w.groupOf(w.b)),
          [w.groupOf(w.b)]: { activeTabId: 'tab-window', recentTabIds: [] }
        }
      },
      panes: {
        [w.row(w.a)]: w.mainPane,
        [w.row(w.b)]: { activeLeafId: 'tab-window', expandedLeafId: null }
      }
    })
    // The owner's save keeps main's entry for the tab window's group instead of its stale copy.
    expect(fence(MAIN_WINDOW_KEY)).toEqual({
      workspaces: [WS],
      groups: {
        [WS]: {
          ...w.mainGroupsBut(w.groupOf(w.a)),
          [w.groupOf(w.a)]: { activeTabId: MAIN_WINDOW_KEY, recentTabIds: [] }
        }
      },
      panes: {
        [w.row(w.a)]: { activeLeafId: MAIN_WINDOW_KEY, expandedLeafId: null },
        [w.row(w.b)]: w.mainPaneOf(w.b)
      }
    })
  })

  it('a window drawing none of the workspace writes nothing for it', () => {
    const w = splitWorkspace()
    const fenced = fenceWindowViewRecord(
      w.stored,
      { workspaces: [WS], scrollback: { [w.leaf(w.a)]: { buffer: 'x' } } },
      LOCAL_EXECUTION_HOST_ID,
      'other-window',
      () => MAIN_WINDOW_KEY,
      true,
      () => ({ kind: 'none' })
    )
    expect(fenced).toEqual({ workspaces: [], scrollback: {} })
  })

  it('skips full-partition tab/file/browser scans when fencing workspace-keyed entry or field patches', () => {
    const ownedWs = 'repo-1::/tmp/owned'
    const foreignWs = 'repo-1::/tmp/foreign'
    const untouchedWs = 'repo-1::/tmp/untouched'
    const makeTab = (id: string, worktreeId: string) => ({
      id,
      ptyId: null,
      worktreeId,
      title: 'zsh',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    })
    const stored = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        [ownedWs]: [makeTab('tab-owned', ownedWs)],
        [foreignWs]: [makeTab('tab-foreign', foreignWs)],
        [untouchedWs]: [makeTab('tab-untouched', untouchedWs)]
      }
    }
    const queriedWorkspaces = new Set<string>()
    const ownerOf: WorkspaceOwnerLookup = (ws) => {
      queriedWorkspaces.add(ws)
      return ws.endsWith(`|${foreignWs}`) ? 'popout-1' : MAIN_WINDOW_KEY
    }

    // Workspace-keyed entry patch with empty fields must not scan stored.tabsByWorktree or openFilesByWorktree.
    const entryResult = fenceWindowSessionEntriesPatch(
      stored,
      {
        fields: {},
        entries: {
          lastVisitedAtByWorktreeId: {
            set: { [ownedWs]: 10, [foreignWs]: 20 },
            remove: []
          }
        }
      },
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      ownerOf,
      true
    )
    expect(entryResult.entriesPatch.entries.lastVisitedAtByWorktreeId).toEqual({
      set: { [ownedWs]: 10 },
      remove: []
    })
    expect(entryResult.rejectedForeignWrite).toBe(true)
    expect(queriedWorkspaces.size).toBe(2)
    expect([...queriedWorkspaces].some((ws) => ws.includes(untouchedWs))).toBe(false)

    // Field patch with only activeWorktreeId must also avoid scanning stored.tabsByWorktree.
    queriedWorkspaces.clear()
    const fieldResult = fenceWindowSessionPatch(
      stored,
      { activeWorktreeId: ownedWs },
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      ownerOf,
      true
    )
    expect(fieldResult.patch).toEqual({ activeWorktreeId: ownedWs })
    expect(queriedWorkspaces.size).toBe(0)

    // Tab-keyed entry patch still lazily collects owned tabs and rejects foreign tabs.
    const tabResult = fenceWindowSessionEntriesPatch(
      stored,
      {
        fields: {},
        entries: {
          localOnlyScrollbackByTabId: {
            set: { 'tab-owned': { a: '1' }, 'tab-foreign': { b: '2' } },
            remove: []
          }
        }
      },
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      ownerOf,
      true
    )
    expect(tabResult.entriesPatch.entries.localOnlyScrollbackByTabId).toEqual({
      set: { 'tab-owned': { a: '1' } },
      remove: []
    })
    expect(tabResult.rejectedForeignWrite).toBe(true)
  })

  it('preserves and saves browserPagesByWorkspace per group when a browser tab is popped out', () => {
    const mainBrowserId = 'browser-main'
    const poppedBrowserId = 'browser-popped'
    const mainPage = {
      id: 'page-main-1',
      workspaceId: mainBrowserId,
      worktreeId: WS,
      url: 'https://example.invalid/main',
      title: 'Main browser',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 1
    }
    const poppedPage1 = {
      id: 'page-pop-1',
      workspaceId: poppedBrowserId,
      worktreeId: WS,
      url: 'https://example.invalid/proof',
      title: 'Rollback proof',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 2
    }
    const poppedPage2 = {
      id: 'page-pop-2',
      workspaceId: poppedBrowserId,
      worktreeId: WS,
      url: 'https://example.invalid/second-page',
      title: 'Second page',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 3
    }
    const mainGroupId = '10000000-0000-4000-8000-000000000001'
    const popGroupId = '10000000-0000-4000-8000-000000000002'
    const mainTabId = 'tab-browser-main'
    const popTabId = 'tab-browser-popped'
    const stored = {
      ...getDefaultWorkspaceSession(),
      browserTabsByWorktree: {
        [WS]: [
          {
            id: mainBrowserId,
            worktreeId: WS,
            activePageId: mainPage.id,
            pageIds: [mainPage.id],
            url: mainPage.url,
            title: mainPage.title,
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 1
          },
          {
            id: poppedBrowserId,
            worktreeId: WS,
            activePageId: poppedPage1.id,
            pageIds: [poppedPage1.id],
            url: poppedPage1.url,
            title: poppedPage1.title,
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 2
          }
        ]
      },
      browserPagesByWorkspace: {
        [mainBrowserId]: [mainPage],
        [poppedBrowserId]: [poppedPage1]
      },
      unifiedTabs: {
        [WS]: [
          {
            id: mainTabId,
            entityId: mainBrowserId,
            groupId: mainGroupId,
            worktreeId: WS,
            contentType: 'browser' as const,
            label: mainPage.title,
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          },
          {
            id: popTabId,
            entityId: poppedBrowserId,
            groupId: popGroupId,
            worktreeId: WS,
            contentType: 'browser' as const,
            label: poppedPage1.title,
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 2
          }
        ]
      },
      tabGroups: {
        [WS]: [
          { id: mainGroupId, worktreeId: WS, activeTabId: mainTabId, tabOrder: [mainTabId] },
          { id: popGroupId, worktreeId: WS, activeTabId: popTabId, tabOrder: [popTabId] }
        ]
      },
      tabGroupLayouts: {
        [WS]: {
          type: 'split' as const,
          direction: 'horizontal' as const,
          first: { type: 'leaf' as const, groupId: mainGroupId },
          second: { type: 'leaf' as const, groupId: popGroupId },
          ratio: 0.5
        }
      }
    }
    const shareOf = (windowKey: string): WorkspaceShare =>
      windowKey === MAIN_WINDOW_KEY
        ? { kind: 'groups', groupIds: new Set([mainGroupId]) }
        : windowKey === 'tab-win'
          ? { kind: 'groups', groupIds: new Set([popGroupId]) }
          : { kind: 'none' }
    const fencer = createWindowSessionFencer({
      ownerOf: () => MAIN_WINDOW_KEY,
      shareOf,
      hasSecondaryClaims: () => true,
      updateWindowView: () => {}
    })

    // 1. Main drops poppedBrowserId via session:patch-entries after pop-out: must NOT wipe poppedBrowserId.
    const mainEntries = fencer.fenceEntriesPatch(
      stored,
      {
        fields: {},
        entries: {
          browserPagesByWorkspace: {
            set: {},
            remove: [poppedBrowserId]
          }
        }
      },
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY
    )
    expect(mainEntries.entries.browserPagesByWorkspace).toBeUndefined()

    // 2. Main shutdown checkpoint (session:set + windowViewSaveForMain) holds only mainBrowserId: poppedBrowserId must survive.
    const fencedMainShutdown = fencer.fenceState(
      stored,
      {
        ...getDefaultWorkspaceSession(),
        browserPagesByWorkspace: { [mainBrowserId]: [mainPage] }
      },
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY
    )
    const afterMainShutdown = windowViewSaveForMain(
      stored,
      fencedMainShutdown,
      LOCAL_EXECUTION_HOST_ID,
      undefined
    )
    expect(afterMainShutdown.browserPagesByWorkspace).toEqual({
      [mainBrowserId]: [mainPage],
      [poppedBrowserId]: [poppedPage1]
    })

    // 3. Tab window adds a second (inactive) page via session:patch-entries: must be accepted.
    const tabEntries = fencer.fenceEntriesPatch(
      afterMainShutdown,
      {
        fields: {},
        entries: {
          browserPagesByWorkspace: {
            set: { [poppedBrowserId]: [poppedPage1, poppedPage2] },
            remove: []
          }
        }
      },
      LOCAL_EXECUTION_HOST_ID,
      'tab-win'
    )
    expect(tabEntries.entries.browserPagesByWorkspace).toEqual({
      set: { [poppedBrowserId]: [poppedPage1, poppedPage2] },
      remove: []
    })

    // 4. Tab window shutdown checkpoint saves both pages while preserving mainBrowserId.
    const fencedTabShutdown = fencer.fenceState(
      afterMainShutdown,
      {
        ...getDefaultWorkspaceSession(),
        browserPagesByWorkspace: { [poppedBrowserId]: [poppedPage1, poppedPage2] }
      },
      LOCAL_EXECUTION_HOST_ID,
      'tab-win'
    )
    const afterTabShutdown = windowViewSaveForMain(
      afterMainShutdown,
      fencedTabShutdown,
      LOCAL_EXECUTION_HOST_ID,
      undefined
    )
    expect(afterTabShutdown.browserPagesByWorkspace).toEqual({
      [mainBrowserId]: [mainPage],
      [poppedBrowserId]: [poppedPage1, poppedPage2]
    })

    // 5. Tab window session:patch also writes poppedBrowserId and preserves mainBrowserId.
    const tabPatch = fencer.fencePatch(
      afterMainShutdown,
      {
        browserPagesByWorkspace: { [poppedBrowserId]: [poppedPage1, poppedPage2] }
      },
      LOCAL_EXECUTION_HOST_ID,
      'tab-win'
    )
    expect(tabPatch.browserPagesByWorkspace).toEqual({
      [mainBrowserId]: [mainPage],
      [poppedBrowserId]: [poppedPage1, poppedPage2]
    })

    // 6. Direct fenceWindowSessionStateSave (used by shutdown checkpoint service) preserves/writes per share.
    const directTabState = fenceWindowSessionStateSave(
      afterMainShutdown,
      {
        ...getDefaultWorkspaceSession(),
        browserPagesByWorkspace: { [poppedBrowserId]: [poppedPage1, poppedPage2] }
      },
      LOCAL_EXECUTION_HOST_ID,
      'tab-win',
      () => MAIN_WINDOW_KEY,
      true,
      undefined,
      shareOf
    ).state
    expect(directTabState.browserPagesByWorkspace).toEqual({
      [mainBrowserId]: [mainPage],
      [poppedBrowserId]: [poppedPage1, poppedPage2]
    })

    // 7. Read projection (session:get) scopes browserPagesByWorkspace per group share.
    const mainRead = projectWindowSessionForRead(
      afterTabShutdown,
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      () => MAIN_WINDOW_KEY,
      true,
      undefined,
      shareOf
    )
    expect(Object.keys(mainRead.browserPagesByWorkspace ?? {})).toEqual([mainBrowserId])
    const tabRead = projectWindowSessionForRead(
      afterTabShutdown,
      LOCAL_EXECUTION_HOST_ID,
      'tab-win',
      () => MAIN_WINDOW_KEY,
      true,
      undefined,
      shareOf
    )
    expect(tabRead.browserPagesByWorkspace).toEqual({
      [poppedBrowserId]: [poppedPage1, poppedPage2]
    })

    // 8. Scoped read projection (session:get with workspaceKeys) respects group share too.
    const mainScopedRead = projectWindowSessionForRead(
      afterTabShutdown,
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      () => MAIN_WINDOW_KEY,
      true,
      undefined,
      shareOf,
      new Set([WS])
    )
    expect(mainScopedRead.browserTabsByWorktree?.[WS]?.map((t) => t.id)).toEqual([mainBrowserId])
    expect(Object.keys(mainScopedRead.browserPagesByWorkspace ?? {})).toEqual([mainBrowserId])
    const tabScopedRead = projectWindowSessionForRead(
      afterTabShutdown,
      LOCAL_EXECUTION_HOST_ID,
      'tab-win',
      () => MAIN_WINDOW_KEY,
      true,
      undefined,
      shareOf,
      new Set([WS])
    )
    expect(tabScopedRead.browserTabsByWorktree?.[WS]?.map((t) => t.id)).toEqual([poppedBrowserId])
    expect(tabScopedRead.browserPagesByWorkspace).toEqual({
      [poppedBrowserId]: [poppedPage1, poppedPage2]
    })
  })

  it('fences localOnlyScrollbackByTabId per group in a split workspace', () => {
    const w = splitWorkspace()
    const stored = {
      ...w.stored,
      localOnlyScrollbackByTabId: {
        [w.row(w.a)]: { [w.leaf(w.a)]: 'main-scrollback' },
        [w.row(w.b)]: { [w.leaf(w.b)]: 'tab-scrollback' }
      }
    }
    const fencer = createWindowSessionFencer({
      ownerOf: () => MAIN_WINDOW_KEY,
      shareOf: (windowKey) => w.shareOf(windowKey),
      hasSecondaryClaims: () => true,
      updateWindowView: () => {}
    })

    // Main omitting popped tab b's scrollback keeps b's scrollback intact.
    const afterMain = windowViewSaveForMain(
      stored,
      fencer.fenceState(
        stored,
        {
          ...getDefaultWorkspaceSession(),
          localOnlyScrollbackByTabId: { [w.row(w.a)]: { [w.leaf(w.a)]: 'main-updated' } }
        },
        LOCAL_EXECUTION_HOST_ID,
        MAIN_WINDOW_KEY
      ),
      LOCAL_EXECUTION_HOST_ID,
      undefined
    )
    expect(afterMain.localOnlyScrollbackByTabId).toEqual({
      [w.row(w.a)]: { [w.leaf(w.a)]: 'main-updated' },
      [w.row(w.b)]: { [w.leaf(w.b)]: 'tab-scrollback' }
    })

    // Tab window updating popped tab b's scrollback succeeds while keeping main's tab a intact.
    const afterTab = windowViewSaveForMain(
      afterMain,
      fencer.fenceState(
        afterMain,
        {
          ...getDefaultWorkspaceSession(),
          localOnlyScrollbackByTabId: { [w.row(w.b)]: { [w.leaf(w.b)]: 'tab-updated' } }
        },
        LOCAL_EXECUTION_HOST_ID,
        'tab-win'
      ),
      LOCAL_EXECUTION_HOST_ID,
      undefined
    )
    expect(afterTab.localOnlyScrollbackByTabId).toEqual({
      [w.row(w.a)]: { [w.leaf(w.a)]: 'main-updated' },
      [w.row(w.b)]: { [w.leaf(w.b)]: 'tab-updated' }
    })

    // Scoped read respects group share for tabs, layouts, and localOnlyScrollbackByTabId.
    const mainScoped = projectWindowSessionForRead(
      afterTab,
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      () => MAIN_WINDOW_KEY,
      true,
      undefined,
      (windowKey) => w.shareOf(windowKey),
      new Set([WS])
    )
    expect(mainScoped.tabsByWorktree[WS]?.map((t) => t.id)).toEqual([w.row(w.a)])
    expect(Object.keys(mainScoped.localOnlyScrollbackByTabId ?? {})).toEqual([w.row(w.a)])
    const tabScoped = projectWindowSessionForRead(
      afterTab,
      LOCAL_EXECUTION_HOST_ID,
      'tab-win',
      () => MAIN_WINDOW_KEY,
      true,
      undefined,
      (windowKey) => w.shareOf(windowKey),
      new Set([WS])
    )
    expect(tabScoped.tabsByWorktree[WS]?.map((t) => t.id)).toEqual([w.row(w.b)])
    expect(Object.keys(tabScoped.localOnlyScrollbackByTabId ?? {})).toEqual([w.row(w.b)])
  })
})
