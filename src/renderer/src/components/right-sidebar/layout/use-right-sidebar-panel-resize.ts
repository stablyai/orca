import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { getRenderedSidebarWidthCssValue, useSidebarResize } from '@/hooks/useSidebarResize'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { RIGHT_SIDEBAR_TOP_SHARE_MAX } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { appStoreActions } from '@/store/actions'
import { useSizeReadout } from './right-sidebar-resize-handle'
import { RIGHT_SIDEBAR_MIN_WIDTH } from './right-sidebar-width'
import { useRightSidebarPanelWidth } from './use-right-sidebar-panel-width'

const STACKED_MIN_HEIGHT = 160
/** Fits a chat's tab row, header actions and composer, with the floating workspace button clear of them. */
const STACKED_WORKSPACE_MIN_HEIGHT = 328

/** The share saved for a stacked height. The min height over a shorter shell would give 1 or more,
 *  which hydration and the per-window reader drop, so it stays inside (0, 1). */
export function stackedPanelShare(height: number, shellHeight: number): number {
  return Math.min(RIGHT_SIDEBAR_TOP_SHARE_MAX, height / shellHeight)
}

/** The panel's resizable size: its width beside the workspace, or its height when stacked above it. */
export function useRightSidebarPanelResize({
  isOpen,
  stacked,
  activityBarSideWidth,
  onResizeEnd
}: {
  isOpen: boolean
  stacked: boolean
  activityBarSideWidth: number
  onResizeEnd?: () => void
}) {
  const { maxWidth, renderedWidth } = useRightSidebarPanelWidth()
  const share = useAppStoreKey('rightSidebarTopShare')
  const [shellHeight, setShellHeight] = useState(() => window.innerHeight)
  const minSize = stacked ? STACKED_MIN_HEIGHT : RIGHT_SIDEBAR_MIN_WIDTH
  const maxSize = stacked
    ? Math.max(STACKED_MIN_HEIGHT, shellHeight - STACKED_WORKSPACE_MIN_HEIGHT)
    : maxWidth
  const size = stacked
    ? Math.min(maxSize, Math.max(minSize, Math.round(shellHeight * share)))
    : renderedWidth
  const setSize = useCallback(
    (next: number) =>
      stacked
        ? appStoreActions.setRightSidebarTopShare(stackedPanelShare(next, shellHeight))
        : appStoreActions.setRightSidebarWidth(next),
    [shellHeight, stacked]
  )
  const applyRenderedSize = useCallback(
    (container: HTMLElement, next: number) => {
      container.style.height = stacked ? `${next}px` : ''
      container.style.width = stacked
        ? ''
        : getRenderedSidebarWidthCssValue(isOpen, next, activityBarSideWidth)
    },
    [activityBarSideWidth, isOpen, stacked]
  )
  const handleRef = useRef<HTMLDivElement | null>(null)
  const announceDraftSize = useSizeReadout(handleRef)
  const { containerRef, isResizing, onResizeStart } = useSidebarResize<HTMLDivElement>({
    isOpen,
    width: size,
    minWidth: minSize,
    maxWidth: maxSize,
    deltaSign: stacked ? 1 : -1,
    axis: stacked ? 'y' : 'x',
    applyRenderedSize,
    setWidth: setSize,
    onDraftWidthChange: announceDraftSize,
    onResizeEnd
  })
  useLayoutEffect(() => {
    const shell = stacked ? containerRef.current?.closest('[data-shell-card]') : null
    if (!shell) {
      return
    }
    const update = (): void => setShellHeight(shell.clientHeight || window.innerHeight)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(shell)
    return () => observer.disconnect()
  }, [containerRef, stacked])
  return {
    containerRef,
    onResizeStart,
    handleProps: {
      handleRef,
      isResizing,
      stacked,
      size,
      minSize,
      maxSize,
      onResizeStart,
      onSizeChange: setSize
    }
  }
}
