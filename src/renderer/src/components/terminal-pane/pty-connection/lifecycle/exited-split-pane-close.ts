import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { expectPaneToClose } from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { useAppStore } from '@/store/index'
import { collectLeafIds } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'

/** Layout-owner main closes exited panes; wait for its frame. False (the caller closes it now) for paired-server
 *  ownership, and when main's frame already dropped the pane (another client closed it): no later frame would. */
export function expectExitedSplitPaneClose(pane: {
  worktreeId: string
  tabId: string
  leafId: string | null
}): boolean {
  if (
    !pane.leafId ||
    runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), pane.worktreeId) !== null ||
    !collectLeafIds(useAppStore.getState().terminalLayoutsByTabId[pane.tabId]?.root).includes(
      pane.leafId
    )
  ) {
    return false
  }
  expectPaneToClose(pane.tabId, pane.leafId, 'exit')
  return true
}
