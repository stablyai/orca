import { useAppStore } from '@/store/index'
import {
  rightSidebarWidthKeys,
  selectRightSidebarWidth
} from '@/store/slices/right-sidebar/right-sidebar-project-width'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'
import {
  clampRightSidebarPanelWidth,
  computeMaxRightSidebarPanelWidth,
  selectRightSidebarActivityBarWidth,
  selectRightSidebarOccupiedWidth
} from './right-sidebar-width'
import { useWindowWidth } from './use-window-width'

/** The widest the panel may be now, and the width to draw. The saved width is not changed. */
export function useRightSidebarPanelWidth(): { maxWidth: number; renderedWidth: number } {
  const windowWidth = useWindowWidth()
  const savedWidth = useAppStoreFields(rightSidebarWidthKeys, selectRightSidebarWidth)
  // `orca plugin shot --width` sizes the panel for one capture, so it may cover the left column.
  const captureWidth = usePluginViewCaptureStore((s) => s.panelWidth)
  const occupiedWidth = useAppStore(
    captureWidth === null ? selectRightSidebarOccupiedWidth : selectRightSidebarActivityBarWidth
  )
  return {
    maxWidth: computeMaxRightSidebarPanelWidth(windowWidth, occupiedWidth),
    renderedWidth: clampRightSidebarPanelWidth(
      captureWidth ?? savedWidth,
      windowWidth,
      occupiedWidth
    )
  }
}
