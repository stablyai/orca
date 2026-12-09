import { useEffect, useMemo } from 'react'
import { renderedGridCellsStore } from '@/lib/workspace/grid-view/grid-view-core-store'
import { useAnyBrowserGuestNeedsPaint } from '../../browser-pane/host-guest/retention/browser-guest-paint-retention'
import { NativeChatSurfaceHost } from '../../native-chat/pane/routing/NativeChatSurfaceHost'
import { WorktreeSplitSurface } from './TerminalWorktreeSplitSurface'
import { selectParkedEquivalentMountTabIds } from '../workspace-mounting/startup-terminal-tab-hold'
import { hasPendingBackgroundMounts } from '../workspace-mounting/activation-deferred-tab-admission'
import type { TerminalController } from './use-terminal-controller'
import { GridViewCellChrome, gridViewCellBodyStyle } from './GridViewCellChrome'
import {
  closeGridView,
  useGridViewColumns,
  useCanUseGridView,
  useGridViewState,
  useShownGridColumns
} from '@/lib/workspace/grid-view/grid-view-store'
import { GridViewDropLayer } from './GridViewDropLayer'
import { useGridViewShortcuts } from './use-grid-view-shortcuts'
import { useGridViewPruning } from './use-grid-view-pruning'
import {
  useGridViewReturnTracking,
  useRightSidebarRequestsLeaveGrid
} from './use-grid-view-return-tracking'
import {
  layoutGridView,
  numberGridViewCells,
  type GridViewCellRect,
  type GridViewColumns
} from '@/lib/workspace/grid-view/grid-view-layout'
import { activateGridCell } from '@/lib/workspace/grid-view/grid-view-activation'

/** Cell rectangles for workspaces with a surface; style objects keep identity while the layout holds. */
function useGridCells(
  columns: GridViewColumns | null,
  surfaceIds: ReadonlySet<string>
): {
  columns: GridViewColumns
  rects: GridViewCellRect[]
  bodyStyleById: Map<string, React.CSSProperties>
} {
  return useMemo(() => {
    const visibleColumns = (columns ?? [])
      .map((column) => column.filter((id) => surfaceIds.has(id)))
      .filter((column) => column.length > 0)
    const rects = layoutGridView(visibleColumns)
    return {
      columns: visibleColumns,
      rects,
      bodyStyleById: new Map(rects.map((rect) => [rect.workspaceId, gridViewCellBodyStyle(rect)]))
    }
  }, [columns, surfaceIds])
}

export function TerminalSplitWorkspaceSurfaces({
  controller
}: {
  controller: TerminalController
}): React.JSX.Element | null {
  const {
    activationDeferredMountTabIdsByWorktreeRef,
    activeGroupIdByWorktree,
    activeView,
    activityTerminalPortals,
    anyMountedWorktreeHasLayout,
    backgroundMountTabIdsByWorktreeRef,
    effectiveActiveLayout,
    effectiveParkedTerminalWorktreeIds,
    forceParkedTerminalWorktreeIds,
    getEffectiveLayoutForWorktree,
    prewarmLeasesRef,
    measurableBackgroundWorktreeIdsRef,
    mountedWorktreeIdsRef,
    renderedActiveWorktreeId,
    shownWorktreeIds,
    startupTerminalTabHold,
    workspaceSurfaceIdSet,
    workspaceSurfaces
  } = controller
  useGridViewShortcuts()
  useGridViewPruning()
  useGridViewReturnTracking()
  useRightSidebarRequestsLeaveGrid()
  const gridViewAvailable = useCanUseGridView()
  const gridHasCells = useGridViewColumns().length > 0
  useEffect(() => {
    // With the setting off, a view (including one loaded from disk at startup) ends and is forgotten.
    if (!gridViewAvailable && gridHasCells) {
      closeGridView()
    }
  }, [gridViewAvailable, gridHasCells])
  const gridState = useGridViewState()
  const shownGridColumns = useShownGridColumns()
  // Focus mode (or any workspace opened outside the view): the active one alone, under a header with "Back to view".
  const focusMode =
    activeView === 'terminal' &&
    !shownGridColumns &&
    gridState.columns.length > 0 &&
    renderedActiveWorktreeId !== null
  const focusColumns = useMemo(
    () => (focusMode && renderedActiveWorktreeId ? [[renderedActiveWorktreeId]] : null),
    [focusMode, renderedActiveWorktreeId]
  )
  const cells = useGridCells(
    activeView === 'terminal' ? (shownGridColumns ?? focusColumns) : null,
    workspaceSurfaceIdSet
  )
  // Attention and status capacity treat only the cells drawn here as on screen.
  const drawnCellsKey =
    shownGridColumns && activeView === 'terminal'
      ? cells.rects.map((rect) => rect.workspaceId).join('\n')
      : ''
  useEffect(() => {
    renderedGridCellsStore.setState({ ids: drawnCellsKey ? drawnCellsKey.split('\n') : null })
    return () => renderedGridCellsStore.setState({ ids: null })
  }, [drawnCellsKey])
  const cellNumbers = useMemo(
    () => numberGridViewCells(layoutGridView(gridState.columns)),
    [gridState.columns]
  )
  // Every browser guest has this and TerminalSurface as ancestors; both must allow compositing for remote control to receive frames.
  const retainBrowserGuestPaint = useAnyBrowserGuestNeedsPaint(!effectiveActiveLayout)
  if (!anyMountedWorktreeHasLayout) {
    return null
  }
  const chatsShown = activeView === 'terminal' && Boolean(effectiveActiveLayout)
  const activeChatWorktreeId = chatsShown ? renderedActiveWorktreeId : null
  return (
    <div
      className={`relative flex flex-1 min-w-0 min-h-0 overflow-hidden${
        effectiveActiveLayout
          ? ''
          : retainBrowserGuestPaint
            ? ' opacity-0 pointer-events-none'
            : ' hidden'
      }`}
    >
      {workspaceSurfaces
        .filter((workspace) => mountedWorktreeIdsRef.current.has(workspace.id))
        .map((workspace) => {
          const layout = getEffectiveLayoutForWorktree(workspace.id)
          if (!layout) {
            return null
          }
          const isVisible = activeView === 'terminal' && shownWorktreeIds.has(workspace.id)
          const cellStyle = cells.bodyStyleById.get(workspace.id)
          const shouldMeasureHiddenWorktree =
            !isVisible && measurableBackgroundWorktreeIdsRef.current.has(workspace.id)
          const shouldColdParkTerminalPanes =
            !isVisible &&
            !shouldMeasureHiddenWorktree &&
            effectiveParkedTerminalWorktreeIds.has(workspace.id)
          return (
            <WorktreeSplitSurface
              key={`tab-groups-${workspace.id}`}
              worktreeId={workspace.id}
              worktreePath={workspace.path}
              layout={layout}
              focusedGroupId={activeGroupIdByWorktree[workspace.id]}
              isVisible={isVisible}
              cellStyle={cellStyle}
              onCellPointerDown={cellStyle ? activateGridCell : undefined}
              shouldMeasureHiddenWorktree={shouldMeasureHiddenWorktree}
              prewarmStage={
                shouldMeasureHiddenWorktree
                  ? (prewarmLeasesRef.current.get(workspace.id) ?? null)
                  : null
              }
              shouldColdParkTerminalPanes={shouldColdParkTerminalPanes}
              isForceParked={forceParkedTerminalWorktreeIds.has(workspace.id)}
              activityTerminalPortals={activityTerminalPortals}
              backgroundMountTabIds={
                backgroundMountTabIdsByWorktreeRef.current.get(workspace.id) ?? null
              }
              hasPendingBackgroundMounts={hasPendingBackgroundMounts(
                backgroundMountTabIdsByWorktreeRef.current.get(workspace.id) ?? null
              )}
              activationDeferredMountTabIds={selectParkedEquivalentMountTabIds(
                activationDeferredMountTabIdsByWorktreeRef.current.get(workspace.id),
                startupTerminalTabHold,
                workspace.id
              )}
            />
          )
        })}
      {cells.rects.map((rect) => (
        <GridViewCellChrome
          key={`grid-cell-${rect.workspaceId}`}
          rect={rect}
          path={workspaceSurfaces.find((surface) => surface.id === rect.workspaceId)?.path ?? ''}
          number={cellNumbers.get(rect.workspaceId) ?? null}
          mode={focusMode ? 'focus' : 'grid'}
          isActive={rect.workspaceId === renderedActiveWorktreeId}
        />
      ))}
      {chatsShown && renderedActiveWorktreeId && gridViewAvailable ? (
        <GridViewDropLayer
          // Focus mode drops go into the whole view; with no view, the active workspace is the one cell.
          columns={
            focusMode
              ? gridState.columns
              : cells.rects.length > 0
                ? cells.columns
                : [[renderedActiveWorktreeId]]
          }
          rects={
            cells.rects.length > 0 ? cells.rects : layoutGridView([[renderedActiveWorktreeId]])
          }
        />
      ) : null}
      <NativeChatSurfaceHost
        activeWorktreeId={activeChatWorktreeId}
        shownWorktreeIds={chatsShown ? shownWorktreeIds : null}
        isTerminalViewActive={activeView === 'terminal'}
      />
    </div>
  )
}
