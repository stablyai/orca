import { layoutContainsLeafId } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type {
  CommandOf,
  LayoutRefusalCode
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '../../../../shared/workspace-layout/workspace-layout-model'

/**
 * A create naming a tab main holds. Its own pane exists; any other pane left the tab (closed, or a
 * late restore, wake or recovery) or is another tab's, so it refuses: a create would write nothing
 * and start a terminal no tab shows, and a split would bring back a pane the user closed. Null: not a held tab.
 */
export function heldTabAdmission(
  layout: WorkspaceLayoutModel,
  admission: CommandOf<'createTerminalTab'> & { tabId: string; leafId: string }
): 'exists' | LayoutRefusalCode | null {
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
