import { createStore } from 'zustand/vanilla'
import { gridViewWorkspaceIds, type GridViewColumns } from './grid-view-layout'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

// No app-store import: the store's own slices (attention) read what the grid shows.

// Desktop window state only: never synced to paired clients.
export type GridViewState = {
  columns: GridViewColumns
  /** Focus mode: the active workspace shows alone, with a way back to the view. */
  focused: boolean
  /** The cell to return to when focus mode left the grid for a workspace outside it. */
  returnWorkspaceId: string | null
  /** The execution host each cell was opened on, so host twins open the chosen one; absent = default. */
  hostByWorkspaceId: Readonly<Record<string, ExecutionHostId>>
  /** Cells tagged "come back later": kept until the user acts in the cell or untags it. */
  laterByWorkspaceId: Readonly<Record<string, true>>
}

const EMPTY: GridViewColumns = []
export const CLOSED: GridViewState = {
  columns: EMPTY,
  focused: false,
  returnWorkspaceId: null,
  hostByWorkspaceId: {},
  laterByWorkspaceId: {}
}

export const gridViewStore = createStore<GridViewState>(() => CLOSED)

/** Turns true once the saved grid has loaded (or there was none), so cleanup sees the real layout. */
export const gridViewHydrationStore = createStore<{ hydrated: boolean }>(() => ({
  hydrated: false
}))

export function inGrid(columns: GridViewColumns, workspaceId: string | null): boolean {
  return workspaceId !== null && columns.some((column) => column.includes(workspaceId))
}

/** The grid shows while not in focus mode and its workspaces include the active one. */
export function shownGridColumns(
  state: GridViewState,
  activeWorkspaceId: string | null
): GridViewColumns | null {
  return !state.focused && inGrid(state.columns, activeWorkspaceId) ? state.columns : null
}

/** Workspaces on screen in the terminal workbench ("shown"); only the active one owns input. */
export function getShownWorkspaceIds(
  state: GridViewState,
  activeWorkspaceId: string | null
): readonly string[] {
  const grid = shownGridColumns(state, activeWorkspaceId)
  return grid ? gridViewWorkspaceIds(grid) : activeWorkspaceId ? [activeWorkspaceId] : EMPTY_IDS
}

const EMPTY_IDS: readonly string[] = []

/**
 * Drops cells whose workspace is gone (deleted, moved, rekeyed), so numbering, shortcuts, Back to view
 * and capacity only see live cells. A view left with one cell ends, as when its × is used.
 */
export function pruneGridView(isLive: (workspaceId: string) => boolean): void {
  const state = gridViewStore.getState()
  if (state.columns.every((column) => column.every(isLive))) {
    return
  }
  const columns = state.columns
    .map((column) => column.filter(isLive))
    .filter((column) => column.length > 0)
  if (gridViewWorkspaceIds(columns).length < 2) {
    gridViewStore.setState(CLOSED)
    return
  }
  gridViewStore.setState({
    columns,
    returnWorkspaceId:
      state.returnWorkspaceId !== null && isLive(state.returnWorkspaceId)
        ? state.returnWorkspaceId
        : null,
    hostByWorkspaceId: keepHosts(state.hostByWorkspaceId, columns),
    laterByWorkspaceId: keepLater(state.laterByWorkspaceId, columns)
  })
}

/** Later tags of the cells still in `columns`: a tag belongs to the cell and leaves with it. */
export function keepLater(
  later: Readonly<Record<string, true>>,
  columns: GridViewColumns
): Record<string, true> {
  const ids = new Set(gridViewWorkspaceIds(columns))
  return Object.fromEntries(Object.entries(later).filter(([id]) => ids.has(id)))
}

/** Whether the cell is tagged "come back later". */
export function isGridCellLater(state: GridViewState, workspaceId: string): boolean {
  return state.laterByWorkspaceId[workspaceId] === true && inGrid(state.columns, workspaceId)
}

/** Tags or untags a cell "come back later" (the header's flag, or its shortcut). */
export function toggleGridCellLater(workspaceId: string): void {
  const state = gridViewStore.getState()
  if (!inGrid(state.columns, workspaceId)) {
    return
  }
  const { [workspaceId]: tagged, ...rest } = state.laterByWorkspaceId
  gridViewStore.setState({
    laterByWorkspaceId: tagged ? rest : { ...state.laterByWorkspaceId, [workspaceId]: true }
  })
}

/** The user acted in the cell's workspace (ran a command, sent an agent a message): the tag is done. */
export function clearGridCellLater(workspaceId: string): void {
  const state = gridViewStore.getState()
  if (!state.laterByWorkspaceId[workspaceId]) {
    return
  }
  const { [workspaceId]: _cleared, ...rest } = state.laterByWorkspaceId
  gridViewStore.setState({ laterByWorkspaceId: rest })
}

/**
 * Terminal input in a workspace: the user running something (Enter, or a pasted line) acts on the
 * cell and clears its later tag. Output, and input an agent or a query reply sends, never does.
 */
export function noteGridCellTerminalInput(
  workspaceId: string,
  data: string,
  wasUserInput: boolean
): void {
  if (wasUserInput && data.includes('\r')) {
    clearGridCellLater(workspaceId)
  }
}

/** Host entries for the cells still in `columns`. */
export function keepHosts(
  hosts: Readonly<Record<string, ExecutionHostId>>,
  columns: GridViewColumns
): Record<string, ExecutionHostId> {
  const ids = new Set(gridViewWorkspaceIds(columns))
  return Object.fromEntries(Object.entries(hosts).filter(([id]) => ids.has(id)))
}

/** The host a cell was opened on, when it was not the default one. */
export function gridCellHost(workspaceId: string): ExecutionHostId | undefined {
  return gridViewStore.getState().hostByWorkspaceId[workspaceId]
}

/** Records the host a cell was added from (a drop resolves it from the workspace's row). */
export function setGridCellHost(
  workspaceId: string,
  executionHostId: ExecutionHostId | undefined
): void {
  if (!executionHostId) {
    return
  }
  const state = gridViewStore.getState()
  gridViewStore.setState({
    hostByWorkspaceId: { ...state.hostByWorkspaceId, [workspaceId]: executionHostId }
  })
}

/** The grid cells the workbench draws right now (stored cells without a surface are left out); null off grid. */
export const renderedGridCellsStore = createStore<{ ids: readonly string[] | null }>(() => ({
  ids: null
}))

/**
 * The workspaces on screen beside the active one: every drawn grid cell while the grid shows, else the
 * active workspace alone. A stored cell the workbench is not drawing is not on screen.
 */
export function onScreenWorkspaceIds(activeWorkspaceId: string | null): readonly string[] {
  const shown = getShownWorkspaceIds(gridViewStore.getState(), activeWorkspaceId)
  if (shown.length < 2) {
    return shown
  }
  const drawn = renderedGridCellsStore.getState().ids
  return drawn
    ? shown.filter((id) => drawn.includes(id))
    : activeWorkspaceId
      ? [activeWorkspaceId]
      : []
}

// Set by grid-view-activation, which needs the app store; store slices reach it through this seam.
let emptiedCellHandOver: ((workspaceId: string) => boolean) | null = null

export function setEmptiedGridCellHandOver(handOver: (workspaceId: string) => boolean): void {
  emptiedCellHandOver = handOver
}

/** An emptied grid cell's neighbour that opens becomes active; false when none does or no grid shows it. */
export function handOverEmptiedGridCell(workspaceId: string): boolean {
  return emptiedCellHandOver?.(workspaceId) ?? false
}
