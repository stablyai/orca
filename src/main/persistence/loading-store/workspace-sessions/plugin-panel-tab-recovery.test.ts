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
  const { local } = restorePanelTabs(state.workspaceSession, undefined, saved)
  expect(panelTabsForOlderBuilds(state)).toBeUndefined()
  expect(restorePanelTabs(local, undefined, saved).local).toBe(local)
  const loaded = loadWorkspaceLayout(model.hostId, local, context)
  expect(loaded.layout.workspaces[WS]!.groups).toEqual([
    { id: 'left', tabOrder: ['a', 'board', 'b'] },
    { id: 'right', tabOrder: ['notes'] }
  ])
  expect(loaded.layout.workspaces[WS]!.groupLayout).toEqual(model.workspaces[WS]!.groupLayout)
  const tabs = saveWorkspaceLayout(loaded).unifiedTabs![WS]!
  expect(tabs.map((tab) => tab.customLabel)).toEqual(['Edited', 'Plans', null, null])
})
