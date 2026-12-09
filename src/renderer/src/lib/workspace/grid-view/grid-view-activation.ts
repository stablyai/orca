import { useAppStore } from '@/store'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { resumeEphemeralVmWorkspace } from '@/lib/workspace/activation/sidebar-worktree-activation'
import {
  gridViewNeighbour,
  gridViewWorkspaceIds,
  layoutGridView,
  numberGridViewCells
} from './grid-view-layout'
import {
  enterGridViewFocus,
  getShownWorkspaceIds,
  gridViewStore,
  leaveGridViewFocus,
  removeWorkspaceFromGridView,
  shownGridColumns
} from './grid-view-store'
import { gridCellHost, setEmptiedGridCellHandOver } from './grid-view-core-store'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

function activeWorkspaceId(): string | null {
  return useAppStore.getState().activeWorktreeId
}

/** Opens a cell on the host it was added from, so a host twin opens the chosen copy. */
function revealOptions(workspaceId: string): { executionHostId: ExecutionHostId } | undefined {
  const executionHostId = gridCellHost(workspaceId)
  return executionHostId ? { executionHostId } : undefined
}

/** Already the active workspace, on the host the cell was added from (when it records one). */
function isActiveOnCellHost(workspaceId: string): boolean {
  const { activeWorktreeId, activeWorkspaceExecutionHostId } = useAppStore.getState()
  const host = gridCellHost(workspaceId)
  return activeWorktreeId === workspaceId && (!host || host === activeWorkspaceExecutionHostId)
}

/** Opens a cell's workspace and, as the sidebar does, wakes it when it is a suspended VM; false when refused. */
function openCell(workspaceId: string): boolean {
  if ('refused' in activateAndRevealWorkspaceWithOutcome(workspaceId, revealOptions(workspaceId))) {
    return false
  }
  void resumeEphemeralVmWorkspace(workspaceId)
  return true
}

/** True when the cell's workspace is active afterwards (it already was, or it opened). */
function activate(workspaceId: string): boolean {
  return isActiveOnCellHost(workspaceId) || openCell(workspaceId)
}

/** The first of `candidates` that opens; false when every one is refused. */
function activateFirst(candidates: readonly string[]): boolean {
  return candidates.some(activate)
}

/** A press inside a grid cell makes its workspace the active one (keyboard, sidebar, shortcuts). */
export function activateGridCell(workspaceId: string): void {
  const { activeWorktreeId, activeView } = useAppStore.getState()
  if (activeView !== 'terminal' || isActiveOnCellHost(workspaceId)) {
    return
  }
  if (getShownWorkspaceIds(gridViewStore.getState(), activeWorktreeId).includes(workspaceId)) {
    openCell(workspaceId)
  }
}

/** Focus mode on one cell: it shows alone (with the right sidebar) until "Back to view"; only once it opens. */
export function focusGridCell(workspaceId: string): void {
  if (activate(workspaceId)) {
    enterGridViewFocus(workspaceId)
  }
}

/** ⌥⌘1–9: makes that cell (numbered as in the headers) active, in the grid; false when there is none. */
export function activateGridCellByNumber(cellNumber: number): boolean {
  const numbers = numberGridViewCells(layoutGridView(gridViewStore.getState().columns))
  const workspaceId = [...numbers].find(([, number]) => number === cellNumber)?.[0]
  if (!workspaceId) {
    return false
  }
  leaveGridViewFocus(activeWorkspaceId())
  activate(workspaceId)
  return true
}

/** ⌥⌘0: the active cell alone from the grid; from focus mode, back to the grid. */
export function toggleGridViewFocus(inGrid: boolean): void {
  const active = activeWorkspaceId()
  if (inGrid && active) {
    focusGridCell(active)
  } else {
    backToGridView()
  }
}

/** ⌥⌘arrows: the neighbouring cell becomes active; nothing at an edge. */
export function activateGridNeighbour(direction: 'left' | 'right' | 'up' | 'down'): void {
  const active = activeWorkspaceId()
  const next = active
    ? gridViewNeighbour(gridViewStore.getState().columns, active, direction)
    : null
  if (next) {
    activate(next)
  }
}

/** Opening a workspace from the sidebar while a view exists shows it in focus mode, returning to the cell left. */
export function focusGridViewForSidebarOpen(previousActiveId: string | null): void {
  enterGridViewFocus(previousActiveId)
}

/** Back to the grid on its cell to return to, or the next cell that opens when that one cannot; never removes one. */
export function backToGridView(): void {
  const returnTo = leaveGridViewFocus(activeWorkspaceId())
  if (!returnTo) {
    return
  }
  const candidates = [
    returnTo,
    ...gridViewWorkspaceIds(gridViewStore.getState().columns).filter((id) => id !== returnTo)
  ]
  // A refused cell (path blocked, host offline) stays in the view; only the next one is tried.
  for (const workspaceId of candidates) {
    if (openCell(workspaceId)) {
      return
    }
  }
  // None opens: stay on the workspace shown alone, with the way back kept.
  enterGridViewFocus(activeWorkspaceId())
}

/** × on a cell: the workspace leaves the view but keeps running; the active one hands over to a cell that opens. */
export function removeGridCell(workspaceId: string): void {
  if (activeWorkspaceId() === workspaceId) {
    activateFirst(
      gridViewWorkspaceIds(gridViewStore.getState().columns).filter((id) => id !== workspaceId)
    )
  }
  removeWorkspaceFromGridView(workspaceId)
}

/**
 * A right-sidebar command (Explorer, Search, Source Control, Checks, Ports, toggle) while the grid shows
 * opens the active cell alone, where the right sidebar shows; true when it did.
 */
export function focusActiveCellForRightSidebar(): boolean {
  const { activeWorktreeId, activeView } = useAppStore.getState()
  if (activeView !== 'terminal' || !shownGridColumns(gridViewStore.getState(), activeWorktreeId)) {
    return false
  }
  enterGridViewFocus(activeWorktreeId)
  return true
}

/** The right-sidebar toggle: from the grid it opens the active cell alone with the sidebar open. */
export function toggleRightSidebarFromGrid(actions: {
  toggleRightSidebar: () => void
  setRightSidebarOpen: (open: boolean) => void
}): void {
  if (focusActiveCellForRightSidebar()) {
    actions.setRightSidebarOpen(true)
  } else {
    actions.toggleRightSidebar()
  }
}

/**
 * The active cell's last tab closed: activate its nearest neighbour that opens so the grid stays on
 * screen (the emptied cell stays, empty). False when the workspace is not a cell of the grid on screen,
 * or no other cell opens.
 */
export function activateNeighbourOfEmptiedCell(workspaceId: string): boolean {
  const { activeView } = useAppStore.getState()
  const columns = shownGridColumns(gridViewStore.getState(), workspaceId)
  if (activeView !== 'terminal' || !columns) {
    return false
  }
  const neighbours = (['down', 'up', 'right', 'left'] as const)
    .map((direction) => gridViewNeighbour(columns, workspaceId, direction))
    .filter((id): id is string => id !== null)
  const others = gridViewWorkspaceIds(columns).filter(
    (id) => id !== workspaceId && !neighbours.includes(id)
  )
  return activateFirst([...new Set(neighbours), ...others])
}

setEmptiedGridCellHandOver(activateNeighbourOfEmptiedCell)
