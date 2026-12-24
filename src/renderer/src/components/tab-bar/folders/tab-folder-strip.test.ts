import { describe, expect, it } from 'vitest'
import {
  build,
  testContext,
  WS
} from '../../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import type { LayoutCommand } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import { collapsedFolderTabIds, placeTabFolderLabels } from './tab-folder-strip'
import {
  droppedTabFolderId,
  hiddenTabFolderTabs,
  withoutHiddenTabFolderTabs
} from './tab-folder-hidden-tabs'
import { tabFolderMoveSteps } from './tab-folder-drag'

const buildFolder = { id: 'f1', name: 'Build', tabIds: ['b', 'c'] }
const docs = { id: 'f2', name: 'Docs', tabIds: ['e'] }

describe('tab folders in the strip', () => {
  it('hides a collapsed folder except its active tab', () => {
    const folders = [{ ...buildFolder, collapsed: true }, docs]
    expect([...collapsedFolderTabIds(folders, 'a')]).toEqual(['b', 'c'])
    expect([...collapsedFolderTabIds(folders, 'c')]).toEqual(['b'])
    const state = (enabled: boolean) => ({
      settings: { tabFoldersEnabled: enabled },
      groupsByWorktree: { w: [{ id: 'g', activeTabId: 'a', folders }] }
    })
    expect([...hiddenTabFolderTabs(state(true), 'w', 'g')]).toEqual(['b', 'c'])
    expect(hiddenTabFolderTabs(state(false), 'w', 'g').size).toBe(0)
  })

  it('leaves the hidden tabs of every pane out of terminal cycling, however they are named', () => {
    const state = {
      settings: { tabFoldersEnabled: true },
      groupsByWorktree: {
        w: [
          { id: 'g', activeTabId: 'a', folders: [{ ...buildFolder, collapsed: true }] },
          { id: 'h', activeTabId: 'd', folders: [{ ...docs, collapsed: true }] }
        ]
      },
      unifiedTabsByWorktree: {
        w: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, entityId: `t-${id}` }))
      }
    }
    const tabs = [
      { id: 't-a', tabId: 'a' },
      { id: 't-b', tabId: 'b' },
      { id: 't-d' },
      { id: 't-e' }
    ]
    const shown = (home: string | null) =>
      withoutHiddenTabFolderTabs(state, 'w', tabs, home).map((tab) => tab.id)
    expect(shown(null)).toEqual(['t-a', 't-d'])
    expect(shown('b')).toEqual(['t-a', 't-b', 't-d'])
  })

  it('puts each label before its run, wherever the run is hidden', () => {
    const place = (order: string[], hidden: string[]) =>
      placeTabFolderLabels(order, [buildFolder, docs], new Set(hidden)).map((label) => [
        label.folder.id,
        label.beforeId
      ])
    const order = ['a', 'b', 'c', 'd', 'e']
    expect(place(order, [])).toEqual([
      ['f1', 'b'],
      ['f2', 'e']
    ])
    expect(place(order, ['b', 'c', 'e'])).toEqual([
      ['f1', 'd'],
      ['f2', null]
    ])
    // A collapsed folder's active tab follows its label; two folded neighbors keep their order.
    expect(place(order, ['b'])[0]).toEqual(['f1', 'c'])
    expect(place(['b', 'c', 'e', 'a'], ['b', 'c', 'e'])).toEqual([
      ['f1', 'a'],
      ['f2', 'a']
    ])
  })

  it('gives a dropped tab the folder under the pointer, and none past its end', () => {
    const state = {
      settings: { tabFoldersEnabled: true },
      groupsByWorktree: { w: [{ id: 'g', activeTabId: 'a', folders: [buildFolder] }] }
    }
    const drop = (tabId: string, over: string, pastEnd = false) =>
      droppedTabFolderId(state, 'w', tabId, 'g', { tabId: over, pastEnd })
    expect(drop('a', 'b')).toEqual({ tabFolderId: 'f1' })
    expect(drop('b', 'd')).toEqual({ tabFolderId: null })
    expect(drop('b', 'c', true)).toEqual({ tabFolderId: null })
    expect(drop('a', 'b', true)).toEqual({ tabFolderId: 'f1' })
    const off = { ...state, settings: { tabFoldersEnabled: false } }
    expect(droppedTabFolderId(off, 'w', 'b', 'g', { tabId: 'd', pastEnd: false })).toEqual({
      tabFolderId: 'f1'
    })
  })

  it('moves a whole folder in one write, keeping its members, name and collapsed state', () => {
    const create: LayoutCommand = { type: 'createTerminalTab', workspace: WS }
    const context = testContext()
    const made = build(context, [create, create, create, create, create]).model
    const groupId = made.workspaces[WS]!.groups[0]!.id
    const [a = '', b = '', c = '', d = '', e = ''] = made.workspaces[WS]!.groups[0]!.tabOrder
    const grouped = build(
      context,
      [
        { type: 'setTabFolder', workspace: WS, tabIds: [a, b], folder: { id: 'one', name: 'One' } },
        { type: 'setTabFolder', workspace: WS, tabIds: [d, e], folder: { id: 'two', name: 'Two' } },
        { type: 'updateTabFolder', workspace: WS, groupId, folderId: 'one', collapsed: true }
      ],
      made
    ).model
    const before = grouped.workspaces[WS]!.groups[0]!
    const move = (anchorIds: string[], side: 'left' | 'right') =>
      tabFolderMoveSteps(before, 'one', anchorIds, side)
    expect(move([c], 'left')).toEqual([])
    const moved = build(
      context,
      [{ type: 'moveTabs', workspace: WS, toGroupId: groupId, moves: move([d, e], 'right') }],
      grouped
    ).model.workspaces[WS]!.groups[0]!
    expect(moved.tabOrder).toEqual([c, d, e, a, b])
    expect(moved.folders).toEqual([
      { id: 'one', name: 'One', collapsed: true, tabIds: [a, b] },
      { id: 'two', name: 'Two', tabIds: [d, e] }
    ])
  })
})
