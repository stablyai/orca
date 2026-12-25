import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { useAppStore } from '@/store/index'
import { collectLeafIds } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'

/** Frames carry no caret, so an arriving split tab is drawn with its first pane; put it where it was. */
export function showPaneWithCaret(
  tabId: string,
  leafId: string | null | undefined,
  isInFront: boolean
): void {
  const { terminalLayoutsByTabId, setTabLayout } = useAppStore.getState()
  const layout = terminalLayoutsByTabId[tabId]
  if (!leafId || !collectLeafIds(layout?.root).includes(leafId)) {
    return
  }
  // A pane still to mount reads the layout; one already drawn follows the focus.
  setTabLayout(tabId, { ...layout, activeLeafId: leafId })
  if (isInFront) {
    activateTabAndFocusPane(tabId, leafId)
  }
}
