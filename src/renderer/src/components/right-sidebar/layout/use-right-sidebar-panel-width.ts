import { clampBotPagePanelWidth } from '#shared/bots/layout/bot-page-layout'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'
import {
  clampRightSidebarPanelWidth,
  computeMaxRightSidebarPanelWidth,
  selectRightSidebarActivityBarWidth,
  selectRightSidebarOccupiedWidth
} from './right-sidebar-width'
import { useWindowWidth } from './use-window-width'

/** The widest the panel may be now, and the width to draw. The saved width is not changed. */
export function useRightSidebarPanelWidth(options?: {
  isBotPage?: boolean
  botSavedWidth?: number | null
}): { maxWidth: number; renderedWidth: number } {
  const windowWidth = useWindowWidth()
  const savedWidth = useAppStoreKey('rightSidebarWidth')
  // `orca plugin shot --width` sizes the panel for one capture, so it may cover the left column.
  const captureWidth = usePluginViewCaptureStore((s) => s.panelWidth)
  const occupiedWidth = useAppStore(
    captureWidth === null ? selectRightSidebarOccupiedWidth : selectRightSidebarActivityBarWidth
  )
  const desiredWidth =
    captureWidth ?? (options?.isBotPage ? (options.botSavedWidth ?? savedWidth) : savedWidth)
  if (options?.isBotPage && captureWidth === null) {
    return clampBotPagePanelWidth({
      desiredWidth,
      containerWidth: windowWidth,
      occupiedWidth
    })
  }
  return {
    maxWidth: computeMaxRightSidebarPanelWidth(windowWidth, occupiedWidth),
    renderedWidth: clampRightSidebarPanelWidth(desiredWidth, windowWidth, occupiedWidth)
  }
}
