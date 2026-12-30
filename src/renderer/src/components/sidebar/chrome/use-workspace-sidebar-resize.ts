import { useLayoutEffect, useState } from 'react'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectAppRailWidth } from '@/components/app-rail/app-rail-layout'
import {
  RIGHT_SIDEBAR_MIN_WIDTH,
  selectRightSidebarActivityBarWidth
} from '@/components/right-sidebar/layout/right-sidebar-width'
import { useWindowWidth } from '@/components/right-sidebar/layout/use-window-width'
import {
  SIDEBAR_COLUMNS_MIN_WIDTH,
  SIDEBAR_COLUMNS_MIN_WORKBENCH_WIDTH,
  resolveSidebarColumnsDraw
} from '#shared/sidebar-bots-column'
import { observeSidebarLiveWidth } from './sidebar-live-width'

const MIN_WIDTH = 220
const MAX_WIDTH = 500

/** Width the sidebar can take while the workbench keeps its minimum; unlimited with the Bots column off. */
function useSidebarRoom(enabled: boolean): number | null {
  const windowWidth = useWindowWidth()
  const railWidth = useAppStoreFields(
    ['settings', 'appRailIntroStage', 'appRailPreview'],
    selectAppRailWidth
  )
  const rightSidebarOpen = useAppStoreKey('rightSidebarOpen')
  const rightSidebarWidth = useAppStoreKey('rightSidebarWidth')
  const activityBarWidth = useAppStoreKey('activityBarPosition', (activityBarPosition) =>
    selectRightSidebarActivityBarWidth({ activityBarPosition })
  )
  if (!enabled || windowWidth === null) {
    return null
  }
  // The saved right width, not the drawn one: the right sidebar clamps itself against this sidebar.
  const right = rightSidebarOpen
    ? Math.max(RIGHT_SIDEBAR_MIN_WIDTH, rightSidebarWidth) + activityBarWidth
    : 0
  return windowWidth - railWidth - right - SIDEBAR_COLUMNS_MIN_WORKBENCH_WIDTH
}

/**
 * Sizes the workspace sidebar. With the Bots column on (`columns.enabled`) it also decides whether
 * both columns fit; `columns.wanted` says the sections allow them.
 */
// Why the drawn width: the docked left column can render the list wider than its saved width (a wider titlebar).
export function useWorkspaceSidebarResize(
  isOpen: boolean,
  columns: { enabled: boolean; wanted: boolean } = { enabled: false, wanted: false }
): ReturnType<typeof useSidebarResize<HTMLDivElement>> & { twoColumn: boolean } {
  const sidebarWidth = useAppStoreKey('sidebarWidth')
  const columnsWidth = useAppStoreKey('sidebarColumnsWidth')
  const room = useSidebarRoom(columns.enabled)
  const [wasTwoColumn, setWasTwoColumn] = useState(false)
  const draw = resolveSidebarColumnsDraw({
    wanted: columns.enabled && columns.wanted,
    wasTwoColumn,
    columnsWidth,
    oneColumnWidth: sidebarWidth,
    oneColumnMinWidth: MIN_WIDTH,
    oneColumnMaxWidth: MAX_WIDTH,
    room
  })
  if (draw.twoColumn !== wasTwoColumn) {
    setWasTwoColumn(draw.twoColumn)
  }
  const savedWidth = draw.twoColumn ? (columnsWidth ?? draw.width) : sidebarWidth
  const resize = useSidebarResize<HTMLDivElement>({
    isOpen,
    width: draw.width,
    minWidth: draw.twoColumn ? SIDEBAR_COLUMNS_MIN_WIDTH : MIN_WIDTH,
    maxWidth: draw.maxWidth,
    deltaSign: 1,
    setWidth: draw.twoColumn
      ? (width) => appStoreActions.setSidebarColumnsSize({ width })
      : appStoreActions.setSidebarWidth,
    measureStartSize: (shell) => Math.round(shell.getBoundingClientRect().width),
    // A left drag from a titlebar-widened edge moves nothing on screen, so it must not raise the saved width.
    resolveFinalWidth: (draft, start) => (draft < start ? Math.min(draft, savedWidth) : draft)
  })
  const { containerRef } = resize
  useLayoutEffect(
    () => (containerRef.current ? observeSidebarLiveWidth(containerRef.current) : undefined),
    [containerRef]
  )
  // The titlebar, the drawers and the right sidebar place themselves by the width drawn here.
  const drawnWidth = draw.width === sidebarWidth ? null : draw.width
  useLayoutEffect(() => {
    appStoreActions.setSidebarDrawnWidth(drawnWidth)
    return () => appStoreActions.setSidebarDrawnWidth(null)
  }, [drawnWidth])
  return { ...resize, twoColumn: draw.twoColumn }
}
