import { expect, it } from 'vitest'
import {
  build,
  testContext,
  WS
} from '../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { emptyLayoutBeside } from '../../../../shared/workspace-layout/invariants/workspace-layout-model-rules'
import { loadWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { panelTabsForOlderBuilds, restorePanelTabs } from './plugin-panel-tab-recovery'

const emptyCatalog = { worktreeMeta: {}, folderWorkspaces: [], projectGroups: [] }

it('recovers an omitted inactive workspace only while it exists on the original host', () => {
  const context = testContext()
  const { model } = build(context, [
    {
      type: 'openPluginPanelTab',
      workspace: WS,
      panelTabKey: 'plugin:acme.board/board',
      tabId: 'board',
      groupId: 'left'
    },
    {
      type: 'openPluginPanelTab',
      workspace: WS,
      panelTabKey: 'plugin:acme.board/notes',
      tabId: 'notes',
      groupId: 'right',
      split: { besideGroupId: 'left', direction: 'right' }
    }
  ])
  const saved = panelTabsForOlderBuilds({
    workspaceSession: saveWorkspaceLayout({ ...emptyLayoutBeside(), layout: model })
  })
  const bare = saveWorkspaceLayout({ ...emptyLayoutBeside(), layout: { ...model, workspaces: {} } })
  const meta = {
    displayName: 'Project',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1
  }
  const catalog = { ...emptyCatalog, worktreeMeta: { [WS]: meta } }
  const { local } = restorePanelTabs(bare, undefined, saved, catalog)
  expect(loadWorkspaceLayout(model.hostId, local, context).layout.workspaces[WS]!.groups).toEqual([
    { id: 'left', tabOrder: ['board'] },
    { id: 'right', tabOrder: ['notes'] }
  ])
  expect(panelTabsForOlderBuilds({ workspaceSession: local })).toEqual(saved)
  expect(restorePanelTabs(bare, undefined, saved, emptyCatalog).local).toBe(bare)
  const other = {
    ...emptyCatalog,
    worktreeMeta: { [WS]: { ...meta, hostId: 'ssh:other' as const } }
  }
  expect(restorePanelTabs(bare, undefined, saved, other).local).toBe(bare)
})

it('keeps the panel split when an older writer closes its neighbor and adds a new split', () => {
  const context = testContext()
  const { model } = build(context, [
    { type: 'createTerminalTab', workspace: WS, tabId: 'a', groupId: 'top' },
    {
      type: 'createTerminalTab',
      workspace: WS,
      tabId: 'b',
      groupId: 'bottom',
      split: { besideGroupId: 'top', direction: 'down' }
    },
    {
      type: 'openPluginPanelTab',
      workspace: WS,
      tabId: 'board',
      panelTabKey: 'plugin:acme.board/board',
      groupId: 'panel',
      split: { besideGroupId: 'bottom', direction: 'right' }
    }
  ])
  const saved = panelTabsForOlderBuilds({
    workspaceSession: saveWorkspaceLayout({ ...emptyLayoutBeside(), layout: model })
  })
  const older = build(
    context,
    [
      { type: 'closeTabs', workspace: WS, tabIds: ['board', 'b'] },
      {
        type: 'createTerminalTab',
        workspace: WS,
        tabId: 'c',
        groupId: 'new',
        split: { besideGroupId: 'top', direction: 'right' }
      }
    ],
    model
  )
  const edited = saveWorkspaceLayout({ ...emptyLayoutBeside(), layout: older.model })
  const { local } = restorePanelTabs(edited, undefined, saved, emptyCatalog)
  const loaded = loadWorkspaceLayout(model.hostId, local, context).layout.workspaces[WS]!
  expect(loaded.groups).toEqual([
    { id: 'top', tabOrder: ['a'] },
    { id: 'new', tabOrder: ['c'] },
    { id: 'panel', tabOrder: ['board'] }
  ])
  expect(loaded.groupLayout).toMatchObject({
    direction: 'horizontal',
    first: { direction: 'vertical', first: { groupId: 'top' }, second: { groupId: 'panel' } },
    second: { groupId: 'new' }
  })
})

it('restores dropped panel tabs around a legacy edit and forgets intentional closes', () => {
  const context = testContext()
  const { model } = build(context, [
    { type: 'createTerminalTab', workspace: WS, tabId: 'a', groupId: 'left' },
    {
      type: 'openPluginPanelTab',
      workspace: WS,
      tabId: 'board',
      panelTabKey: 'plugin:acme.board/board'
    },
    { type: 'renameTab', workspace: WS, tabId: 'board', kind: 'custom', title: 'Plans' },
    { type: 'createTerminalTab', workspace: WS, tabId: 'b' },
    {
      type: 'openPluginPanelTab',
      workspace: WS,
      tabId: 'notes',
      panelTabKey: 'plugin:acme.board/notes',
      groupId: 'right',
      split: { besideGroupId: 'left', direction: 'right' }
    }
  ])
  const workspaceSession = saveWorkspaceLayout({ ...emptyLayoutBeside(), layout: model })
  const saved = JSON.parse(JSON.stringify(panelTabsForOlderBuilds({ workspaceSession })))
  const older = build(
    context,
    [
      { type: 'closeTabs', workspace: WS, tabIds: ['board', 'notes'] },
      { type: 'renameTab', workspace: WS, tabId: 'a', kind: 'custom', title: 'Edited' }
    ],
    model
  )
  const state = {
    workspaceSession: saveWorkspaceLayout({ ...emptyLayoutBeside(), layout: older.model })
  }
  const { local } = restorePanelTabs(state.workspaceSession, undefined, saved, emptyCatalog)
  expect(panelTabsForOlderBuilds(state)).toBeUndefined()
  expect(restorePanelTabs(local, undefined, saved, emptyCatalog).local).toBe(local)
  const loaded = loadWorkspaceLayout(model.hostId, local, context)
  expect(loaded.layout.workspaces[WS]!.groups).toEqual([
    { id: 'left', tabOrder: ['a', 'board', 'b'] },
    { id: 'right', tabOrder: ['notes'] }
  ])
  expect(loaded.layout.workspaces[WS]!.groupLayout).toEqual(model.workspaces[WS]!.groupLayout)
  const tabs = saveWorkspaceLayout(loaded).unifiedTabs![WS]!
  expect(tabs.map((tab) => tab.customLabel)).toEqual(['Edited', 'Plans', null, null])
})
