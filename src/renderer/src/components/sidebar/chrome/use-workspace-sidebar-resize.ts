import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent
} from 'react'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectAppRailWidth } from '@/components/app-rail/app-rail-layout'
import {
  RIGHT_SIDEBAR_MIN_WIDTH,
  selectRightSidebarActivityBarWidth
} from '@/components/right-sidebar/layout/right-sidebar-width'
import {
  SIDEBAR_COLUMNS_MIN_WIDTH,
  SIDEBAR_COLUMNS_MIN_WORKBENCH_WIDTH,
  resolveSidebarColumnsDraw
} from '#shared/sidebar-bots-column'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import { observeSidebarLiveWidth } from './sidebar-live-width'

const MIN_WIDTH = 220
const MAX_WIDTH = 500

type WidthBesideSidebarState = Parameters<typeof selectAppRailWidth>[0] &
  Parameters<typeof selectRightSidebarActivityBarWidth>[0] & {
    rightSidebarOpen: boolean
    rightSidebarWidth: number
  }

// The saved right width, not the drawn one: the right sidebar clamps itself against this sidebar.
function selectWidthBesideSidebar(state: WidthBesideSidebarState): number {
  const right = state.rightSidebarOpen
    ? Math.max(RIGHT_SIDEBAR_MIN_WIDTH, state.rightSidebarWidth) +
      selectRightSidebarActivityBarWidth(state)
    : 0
  return selectAppRailWidth(state) + right
}

function subscribeToWindowResize(onChange: () => void): () => void {
  window.addEventListener('resize', onChange)
  return () => window.removeEventListener('resize', onChange)
}

const readWindowWidth = (): number => window.innerWidth
const readNoWidth = (): null => null

/** Width the sidebar can take while the workbench keeps its minimum; unlimited with the Bots column off. */
function useSidebarRoom(enabled: boolean): number | null {
  // Paused with the Bots column off, so window and right-sidebar resizes do not re-render the sidebar.
  const windowWidth = useSyncExternalStore(
    enabled ? subscribeToWindowResize : subscribeToNothing,
    enabled ? readWindowWidth : readNoWidth
  )
  const beside = useAppStoreFieldsWhen(
    enabled,
    [
      'settings',
      'appRailIntroStage',
      'appRailPreview',
      'rightSidebarOpen',
      'rightSidebarWidth',
      'activityBarPosition'
    ],
    selectWidthBesideSidebar,
    0
  )
  return windowWidth === null ? null : windowWidth - beside - SIDEBAR_COLUMNS_MIN_WORKBENCH_WIDTH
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
  const dragStartedTwoColumnRef = useRef(draw.twoColumn)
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
    resolveFinalWidth: (draft, start) => {
      // The layout changed under the drag: its width belongs to the other layout, so save nothing.
      if (dragStartedTwoColumnRef.current !== draw.twoColumn) {
        return draw.width
      }
      // A left drag from a titlebar-widened edge moves nothing on screen, so it must not raise the saved width.
      return draft < start ? Math.min(draft, savedWidth) : draft
    }
  })
  const { containerRef, onResizeStart: startResize } = resize
  const onResizeStart = useCallback(
    (event: ReactMouseEvent) => {
      dragStartedTwoColumnRef.current = draw.twoColumn
      startResize(event)
    },
    [draw.twoColumn, startResize]
  )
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
  return { ...resize, onResizeStart, twoColumn: draw.twoColumn }
}
