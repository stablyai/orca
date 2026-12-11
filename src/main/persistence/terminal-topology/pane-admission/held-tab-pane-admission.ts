import {
  leafIdsOf,
  locatePane
} from '../../../../shared/workspace-layout/commands/workspace-layout-command-steps'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { layoutContainsLeafId } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type {
  CommandOf,
  LayoutApplyOutcome,
  LayoutCommand,
  LayoutRefusalCode
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import {
  paneKeyOf,
  type WorkspaceLayoutModel
} from '../../../../shared/workspace-layout/workspace-layout-model'

/**
 * A create naming a tab main holds. Its own pane exists; any other pane left the tab (closed, or a
 * late restore, wake or recovery) or is another tab's, so it refuses: a create would write nothing
 * and start a terminal no tab shows, and a split would bring back a pane the user closed. Null: not a held tab.
 */
export function heldTabAdmission(
  layout: WorkspaceLayoutModel,
  admission: CommandOf<'createTerminalTab'> & { tabId: string; leafId: string }
): 'exists' | LayoutRefusalCode | null {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return null
  }
  const tab = layout.workspaces[admission.workspace]?.tabs.find(
    (entry) => entry.entityId === admission.tabId || entry.id === admission.tabId
  )
  if (!tab) {
    return null
  }
  if (tab.kind !== 'terminal') {
    return 'invalid_params'
  }
  if (layoutContainsLeafId(tab.panes.root, admission.leafId)) {
    return 'exists'
  }
  const elsewhere = Object.values(layout.workspaces).some((workspace) =>
    workspace.tabs.some(
      (entry) =>
        entry.kind === 'terminal' && layoutContainsLeafId(entry.panes.root, admission.leafId)
    )
  )
  return elsewhere ? 'pane_in_other_tab' : 'pane_not_found'
}

export function closedIds(
  layout: WorkspaceLayoutModel,
  command: LayoutCommand
): LayoutApplyOutcome | null {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return null
  }
  if (command.type === 'createTerminalTab') {
    return command.tabId ? closedCreate(layout, command.tabId) : null
  }
  if (command.type === 'applyDefaultTabs') {
    for (const tab of command.tabs) {
      const closed = closedCreate(layout, tab.tabId)
      if (closed) {
        return closed
      }
    }
  }
  return null
}

/** Runtime creates may target existing client tabs; only client IDs need collision checks. */
export function takenIds(
  layout: WorkspaceLayoutModel,
  command: LayoutCommand
): LayoutApplyOutcome | null {
  if (command.type === 'createTerminalTab') {
    return takenTabId(layout, command)
  }
  if (command.type === 'splitPane') {
    return takenLeafId(layout, command)
  }
  return command.type === 'applyDefaultTabs' ? takenDefaultTabId(layout, command) : null
}

/** Repeated client creates are no-ops on their existing pane; IDs held by another tab refuse. */
function takenTabId(
  layout: WorkspaceLayoutModel,
  command: CommandOf<'createTerminalTab'>
): LayoutApplyOutcome | null {
  const { workspace: key, tabId, leafId } = command
  if (!tabId) {
    return null
  }
  const workspace = layout.workspaces[key]
  const paneKey = leafId ? paneKeyOf(tabId, leafId) : null
  if (workspace && paneKey && locatePane(workspace, paneKey)) {
    return { ok: true, result: { tabId, leafId, paneKey } }
  }
  const holds = Object.values(layout.workspaces).some((entry) =>
    entry.tabs.some((tab) => tab.id === tabId || tab.entityId === tabId)
  )
  return holds ? { ok: false, code: 'tab_exists' } : null
}

/** Closed tab IDs cannot be reused; pane creates may still lift closed-pane fences. */
function closedCreate(layout: WorkspaceLayoutModel, tabId: string): LayoutApplyOutcome | null {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return null
  }
  const closed = Object.values(layout.workspaces).some((entry) => entry.closedTerminalTabs?.[tabId])
  return closed ? { ok: false, code: 'tab_closed' } : null
}

/** Refuse all default tabs if any proposed ID is already taken. */
function takenDefaultTabId(
  layout: WorkspaceLayoutModel,
  command: CommandOf<'applyDefaultTabs'>
): LayoutApplyOutcome | null {
  const ids = new Set(command.tabs.map((tab) => tab.tabId))
  const holds = Object.values(layout.workspaces).some((entry) =>
    entry.tabs.some((tab) => ids.has(tab.id) || ids.has(tab.entityId))
  )
  return holds ? { ok: false, code: 'tab_exists' } : null
}

/** Repeated splits are no-ops on their existing pane; cross-tab leaf IDs refuse. */
function takenLeafId(
  layout: WorkspaceLayoutModel,
  command: CommandOf<'splitPane'>
): LayoutApplyOutcome | null {
  const { workspace: key, tabId, newLeafId } = command
  const workspace = layout.workspaces[key]
  if (!newLeafId || !workspace) {
    return null
  }
  const paneKey = paneKeyOf(tabId, newLeafId)
  if (locatePane(workspace, paneKey)) {
    return { ok: true, result: { leafId: newLeafId, paneKey } }
  }
  const held = workspace.tabs.some(
    (tab) => tab.kind === 'terminal' && leafIdsOf(tab).includes(newLeafId)
  )
  return held ? { ok: false, code: 'pane_in_other_tab' } : null
}
