import { useCallback, useRef } from 'react'
import { getRenderedSidebarWidthCssValue, useSidebarResize } from '@/hooks/useSidebarResize'
import { appStoreActions } from '@/store/actions'
import { useSizeReadout } from './right-sidebar-resize-handle'
import { useBottomSidebar } from './use-bottom-sidebar'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'
import {
  RIGHT_SIDEBAR_MIN_WIDTH,
  clampRightSidebarPanelWidth,
  computeMaxRightSidebarPanelWidth,
  selectRightSidebarActivityBarWidth,
  selectRightSidebarOccupiedWidth
} from './right-sidebar-width'
import { useWindowSize } from './use-window-size'

export function useRightSidebarResize(isOpen: boolean, onResizeEnd?: () => void) {
  const bottom = useBottomSidebar()
  const viewport = useWindowSize(bottom)
  const savedSize = useAppStoreKey(bottom ? 'rightSidebarHeight' : 'rightSidebarWidth')
  const captureWidth = usePluginViewCaptureStore((s) => s.panelWidth)
  const activityWidth = useAppStoreKey('activityBarPosition', (activityBarPosition) =>
    selectRightSidebarActivityBarWidth({ activityBarPosition })
  )
  const reserved = useAppStoreFieldsWhen(
    !bottom && captureWidth === null,
    ['activityBarPosition', 'activeView', 'settings', 'sidebarOpen', 'sidebarWidth'],
    selectRightSidebarOccupiedWidth,
    bottom ? 0 : activityWidth
  )
  const maxWidth = computeMaxRightSidebarPanelWidth(viewport, reserved)
  const size = clampRightSidebarPanelWidth(captureWidth ?? savedSize, viewport, reserved)
  const setSize = bottom
    ? appStoreActions.setRightSidebarHeight
    : appStoreActions.setRightSidebarWidth
  const handleRef = useRef<HTMLDivElement | null>(null)
  const announce = useSizeReadout(handleRef)
  const applyRenderedSize = useCallback(
    (container: HTMLDivElement, draft: number) => {
      container.style.width = bottom
        ? ''
        : getRenderedSidebarWidthCssValue(isOpen, draft, activityWidth)
      container.style.height = bottom ? getRenderedSidebarWidthCssValue(isOpen, draft, 0) : ''
    },
    [activityWidth, bottom, isOpen]
  )
  const { containerRef, isResizing, onResizeStart } = useSidebarResize<HTMLDivElement>({
    isOpen,
    width: size,
    minWidth: RIGHT_SIDEBAR_MIN_WIDTH,
    maxWidth,
    axis: bottom ? 'y' : 'x',
    deltaSign: -1,
    setWidth: setSize,
    applyRenderedSize,
    onDraftWidthChange: announce,
    onResizeEnd
  })
  return {
    bottom,
    containerRef,
    handleRef,
    onResizeStart,
    handleProps: {
      bottom,
      handleRef,
      isResizing,
      size,
      maxSize: maxWidth,
      onResizeStart,
      onSizeChange: setSize
    }
  }
}
