import type { UISlice, UISliceSet } from './ui-slice-contract'
import {
  restoreTabSidePanelWidth,
  TAB_SIDE_PANEL_DEFAULT_WIDTH
} from '../../../../../shared/workspace-layout/tab-groups/tab-side-panel-width'

export function createUiTabSidePanelActions(
  set: UISliceSet
): Pick<UISlice, 'tabSidePanelWidth' | 'setTabSidePanelWidth'> {
  return {
    tabSidePanelWidth: TAB_SIDE_PANEL_DEFAULT_WIDTH,
    setTabSidePanelWidth: (width) =>
      set((s) => ({
        tabSidePanelWidth: restoreTabSidePanelWidth(width, s.tabSidePanelWidth)
      }))
  }
}
