import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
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
  const [a, b] = results.map((result) => result.tabId!) as [string, string]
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
      { workspaces: [WS], scrollback: { [w.leaf(w.a)]: { text: 'x' } as never } },
      LOCAL_EXECUTION_HOST_ID,
      'other-window',
      () => MAIN_WINDOW_KEY,
      true,
      () => ({ kind: 'none' })
    )
    expect(fenced).toEqual({ workspaces: [], scrollback: {} })
  })
})
