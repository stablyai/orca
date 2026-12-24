import { describe, expect, it } from 'vitest'
import {
  build,
  testContext,
  WS
} from '../../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import type { LayoutCommand } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '../../../../../shared/workspace-layout/workspace-layout-model'
import { tabOrderAnchor } from '../../../../../shared/workspace-layout/tab-groups/tab-order'
import { personWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import { openedTabFolder } from './opened-tab-folder'
import { tabFolderChipDrop } from './tab-folder-chip-drop'

const create: LayoutCommand = { type: 'createTerminalTab', workspace: WS }

/** Pane 1: p (pinned), a and b in Build, c. Pane 2: x in Docs, y. */
function twoPanes() {
  const context = testContext()
  const made = build(context, [create, create, create, create, create, create]).model
  const [p, a, b, c, x, y] = made.workspaces[WS]!.groups[0]!.tabOrder
  if (!p || !a || !b || !c || !x || !y) {
    throw new Error('expected six tabs')
  }
  const first = made.workspaces[WS]!.groups[0]!.id
  const split = build(
    context,
    [
      { type: 'setTabProps', workspace: WS, tabId: p, isPinned: true },
      { type: 'setTabFolder', workspace: WS, tabIds: [a, b], folder: { name: 'Build' } },
      { type: 'splitGroup', workspace: WS, tabId: x, besideGroupId: first, direction: 'right' }
    ],
    made
  ).model
  const second = split.workspaces[WS]!.groups[1]!.id
  const model = build(
    context,
    [
      { type: 'moveTab', workspace: WS, tabId: y, toGroupId: second, index: 1, afterTabId: x },
      { type: 'setTabFolder', workspace: WS, tabIds: [x], folder: { name: 'Docs' } }
    ],
    split
  ).model
  const ids = { p, a, b, c, x, y }
  return { context, model, ids, first, second }
}

/** The window's store as main's frame draws the model; `active` is each group's active tab. */
function storeOf(model: WorkspaceLayoutModel, active: Record<string, string>, enabled = true) {
  const workspace = model.workspaces[WS]!
  const pinned = new Set(workspace.tabs.flatMap((tab) => (tab.isPinned ? [tab.id] : [])))
  return {
    settings: { tabFoldersEnabled: enabled },
    groupsByWorktree: {
      [WS]: workspace.groups.map((group) => ({ ...group, activeTabId: active[group.id] ?? null }))
    },
    unifiedTabsByWorktree: {
      [WS]: workspace.groups.flatMap((group) =>
        group.tabOrder.map((id) => ({ id, groupId: group.id, isPinned: pinned.has(id) }))
      )
    }
  }
}

function foldersOf(model: WorkspaceLayoutModel, at: number) {
  const group = model.workspaces[WS]!.groups[at]!
  return (group.folders ?? []).map((folder) => [folder.name, folder.tabIds])
}

describe('the tab folder of a new or dropped tab', () => {
  it('opens a new tab in no folder, or in the folder of the tab it came from', () => {
    const { context, model, ids, first } = twoPanes()
    const buildFolder = model.workspaces[WS]!.groups[0]!.folders![0]!.id
    const store = storeOf(model, { [first]: ids.a })
    expect(openedTabFolder(store, WS, first, undefined)).toEqual({})
    expect(openedTabFolder(store, WS, first, null)).toEqual({})
    expect(openedTabFolder(store, WS, first, { fromTabId: ids.c })).toEqual({})
    const fromB = openedTabFolder(store, WS, first, { fromTabId: ids.b })
    expect(fromB).toEqual({ tabFolder: { id: buildFolder } })
    const off = storeOf(model, { [first]: ids.a }, false)
    expect(openedTabFolder(off, WS, first, { fromTabId: ids.b })).toEqual({})
    const teammate = personWorkspaceKey({ folderWorkspaceId: 'f', botId: 'b', accountId: 'a' })
    const theirs = { ...store, groupsByWorktree: { [teammate]: store.groupsByWorktree[WS] } }
    expect(openedTabFolder(theirs, teammate, first, { fromTabId: ids.b })).toEqual({})
    // Main applies it in the open's own write: the new tab ends Build's run.
    const opened = build(context, [{ ...create, groupId: first, ...fromB }], model)
    const tabId = opened.results[0]!.tabId!
    expect(foldersOf(opened.model, 0)).toEqual([['Build', [ids.a, ids.b, tabId]]])
  })

  it('turns a tab dropped on a label into one folder change or one move', () => {
    const { context, model, ids, first } = twoPanes()
    const buildFolder = model.workspaces[WS]!.groups[0]!.folders![0]!.id
    const store = storeOf(model, {})
    const chip = (folderId: string) =>
      ({ kind: 'tab-folder-chip', worktreeId: WS, groupId: first, folderId }) as const
    // As the window sends it: a folder change, or a move to the end of the label's pane.
    const sent = (tabId: string, folderId: string): WorkspaceLayoutModel => {
      const drop = tabFolderChipDrop(store, tabId, chip(folderId))
      if (!drop) {
        throw new Error('expected a drop')
      }
      const order = model.workspaces[WS]!.groups[0]!.tabOrder
      const command: LayoutCommand =
        drop.kind === 'folder'
          ? {
              type: 'setTabFolder',
              workspace: WS,
              tabIds: [drop.tabId],
              folder: { id: drop.tabFolderId }
            }
          : {
              type: 'moveTab',
              workspace: WS,
              tabId: drop.tabId,
              toGroupId: drop.groupId,
              index: order.length,
              afterTabId: tabOrderAnchor(order, order.length),
              tabFolderId: drop.tabFolderId
            }
      return build(context, [command], model).model
    }

    // Nothing to send: a pinned tab, its own folder, a folder gone, the setting off.
    expect(tabFolderChipDrop(store, ids.p, chip(buildFolder))).toBeNull()
    expect(tabFolderChipDrop(store, ids.a, chip(buildFolder))).toBeNull()
    expect(tabFolderChipDrop(store, ids.c, chip('gone'))).toBeNull()
    const off = { ...store, settings: { tabFoldersEnabled: false } }
    expect(tabFolderChipDrop(off, ids.c, chip(buildFolder))).toBeNull()

    // Same pane: c joins at the end of Build's run.
    expect(foldersOf(sent(ids.c, buildFolder), 0)).toEqual([['Build', [ids.a, ids.b, ids.c]]])
    // Another pane: one move brings y into this pane and into Build, at the end of its run.
    const moved = sent(ids.y, buildFolder)
    expect(moved.workspaces[WS]!.groups[0]!.tabOrder).toEqual([ids.p, ids.a, ids.b, ids.y, ids.c])
    expect(foldersOf(moved, 0)).toEqual([['Build', [ids.a, ids.b, ids.y]]])
  })
})
