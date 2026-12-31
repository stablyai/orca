import React, { useLayoutEffect, useRef } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { getNextSidebarResizeWidth } from '@/hooks/useSidebarResize'
import { PanelDragHandleBand } from '@/components/pane-resize/PaneSplitResizeHandle'
import {
  selectRailPageHidesWorkspaceList,
  WORKSPACE_LIST_REGION_ID
} from '@/components/app-rail/app-rail-layout'
import { recordRailPageListFocusLoss } from '@/components/app-rail/rail-page-list-focus-loss'
import {
  WORKSPACE_SIDEBAR_MIN_WIDTH,
  WORKSPACE_SIDEBAR_MAX_WIDTH,
  resolveWorkspaceSidebarFinalWidth
} from './use-workspace-sidebar-resize'

// Why: start on the divider pixel so pointing at the visible seam resizes instead of scrolling the list.
// No wider than the terminal's own padding, or it lies on the first column and eats its clicks.
export const WORKTREE_SIDEBAR_RESIZE_HANDLE_CLASS_NAME =
  'peer absolute -right-1 top-0 z-20 h-full w-1 cursor-col-resize'
// Why: an open drawer covers the outer side of the seam, so keep the inner overlap wide enough to grab and the
// focus line inside it.
const WORKTREE_SIDEBAR_RESIZE_HANDLE_UNDER_DRAWER_CLASS_NAME =
  '-right-1.5 w-3 [&>.panel-drag-handle-band]:left-[5px]!'

export function SidebarResizeSeam({
  drawerCoversSeam,
  containerRef,
  isResizing,
  onResizeStart
}: {
  drawerCoversSeam: boolean
  containerRef: React.RefObject<HTMLDivElement | null>
  isResizing: boolean
  onResizeStart: (event: React.MouseEvent) => void
}): React.JSX.Element {
  const t = useTranslate()
  const width = useAppStoreKey('sidebarWidth')
  const handleRef = useRef<HTMLDivElement | null>(null)

  // The drawn sidebar may be wider than its saved width; also update during pointer drags.
  useLayoutEffect(() => {
    const shell = containerRef.current
    if (!shell) {
      return
    }
    const updateReadout = (size: number): void => {
      const drawn = Math.round(size)
      handleRef.current?.setAttribute('aria-valuenow', String(drawn))
      handleRef.current?.setAttribute('aria-valuetext', `${drawn}px`)
    }
    updateReadout(shell.getBoundingClientRect().width)
    const observer = new ResizeObserver(([entry]) =>
      updateReadout(entry.borderBoxSize[0].inlineSize)
    )
    observer.observe(shell, { box: 'border-box' })
    return () => observer.disconnect()
  }, [containerRef, width])

  // A rail page unmounts this seam with the list, before the list's own focus check can see it.
  useLayoutEffect(() => {
    const handle = handleRef.current
    return () => {
      if (
        document.activeElement === handle &&
        selectRailPageHidesWorkspaceList(useAppStore.getState())
      ) {
        recordRailPageListFocusLoss()
      }
    }
  }, [])

  return (
    <div
      ref={handleRef}
      data-sidebar-resize-handle=""
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-controls={WORKSPACE_LIST_REGION_ID}
      aria-label={t('components.paneResize.resizeSidebar', 'Resize sidebar')}
      aria-valuemin={WORKSPACE_SIDEBAR_MIN_WIDTH}
      aria-valuemax={WORKSPACE_SIDEBAR_MAX_WIDTH}
      aria-valuenow={width}
      aria-valuetext={`${width}px`}
      // No highlight on hover or pointer drag; only keyboard focus shows a line.
      className={cn(
        WORKTREE_SIDEBAR_RESIZE_HANDLE_CLASS_NAME,
        'panel-drag-handle is-vertical is-edge-left',
        drawerCoversSeam && WORKTREE_SIDEBAR_RESIZE_HANDLE_UNDER_DRAWER_CLASS_NAME
      )}
      onMouseDown={(event) => {
        if (document.activeElement === event.currentTarget) {
          event.currentTarget.blur()
        }
        onResizeStart(event)
      }}
      onKeyDown={(event) => {
        if (isResizing || event.metaKey || event.ctrlKey || event.altKey) {
          return
        }
        const step = event.shiftKey ? 64 : 16
        const delta = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
        const start = Math.round(containerRef.current?.getBoundingClientRect().width ?? width)
        const draft =
          event.key === 'Home'
            ? WORKSPACE_SIDEBAR_MIN_WIDTH
            : event.key === 'End'
              ? WORKSPACE_SIDEBAR_MAX_WIDTH
              : delta
                ? getNextSidebarResizeWidth({
                    clientX: delta,
                    startX: 0,
                    startWidth: start,
                    deltaSign: 1,
                    minWidth: WORKSPACE_SIDEBAR_MIN_WIDTH,
                    maxWidth: WORKSPACE_SIDEBAR_MAX_WIDTH
                  })
                : null
        if (draft === null) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        const next =
          event.key === 'Home' || event.key === 'End'
            ? draft
            : resolveWorkspaceSidebarFinalWidth(draft, start, width)
        if (next !== width) {
          appStoreActions.setSidebarWidth(next)
        }
      }}
    >
      <PanelDragHandleBand />
    </div>
  )
}
