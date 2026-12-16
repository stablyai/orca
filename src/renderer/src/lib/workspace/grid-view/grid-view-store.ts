import { useMemo } from 'react'
import { useStore } from 'zustand'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  addToGridView,
  gridViewWorkspaceIds,
  removeFromGridView,
  type GridViewColumns
} from './grid-view-layout'
import { loadSavedGridView, saveGridView } from './grid-view-persistence'
import {
  CLOSED,
  getShownWorkspaceIds,
  gridViewHydrationStore,
  gridViewStore,
  inGrid,
  keepHosts,
  clearWorkspaceLater,
  shownGridColumns,
  type GridViewState
} from './grid-view-core-store'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isMainWindow } from '../ownership/window-ownership-identity'

export { getShownWorkspaceIds, gridViewStore, shownGridColumns, type GridViewState }
import type { GridViewScreen } from '../../../../../shared/keybindings/grid-view-shortcuts'

// Popped-out windows show one workspace or a scoped set, and must not write the main window's saved grid.
function isOutsideMainDesktopWindow(): boolean {
  return (
    (globalThis as { __ORCA_WEB_CLIENT__?: boolean }).__ORCA_WEB_CLIENT__ === true ||
    !isMainWindow()
  )
}

function isGridViewSettingOn(): boolean {
  return useAppStore.getState().settings?.experimentalGridView === true
}

/** The desktop main window only, behind Settings → Experimental → Grid view. */
export function canUseGridView(): boolean {
  return !isOutsideMainDesktopWindow() && isGridViewSettingOn()
}

export function useCanUseGridView(): boolean {
  const settingOn = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalGridView === true
  )
  return !isOutsideMainDesktopWindow() && settingOn
}

// The view a restart (or crash) left open comes back from the main-process file; cells whose
// workspace is gone are skipped when drawn. Nothing is saved until that load settles.
const SAVE_DEBOUNCE_MS = 100
let hydrated = false
let saveTimer: ReturnType<typeof setTimeout> | null = null
gridViewStore.subscribe(() => {
  if (!hydrated) {
    return
  }
  if (saveTimer) {
    clearTimeout(saveTimer)
  }
  saveTimer = setTimeout(flushGridViewSave, SAVE_DEBOUNCE_MS)
})

/** Sends a pending save now: after a move's pointer-up, and as the window unloads (quit waits for it). */
export function flushGridViewSave(): void {
  if (!saveTimer) {
    return
  }
  clearTimeout(saveTimer)
  saveTimer = null
  saveGridView(gridViewStore.getState())
}

if (!isOutsideMainDesktopWindow()) {
  globalThis.addEventListener?.('pagehide', flushGridViewSave)
  void loadSavedGridView().then((saved) => {
    // A view built before the load answered wins over the saved one; tags from both stay.
    const current = gridViewStore.getState()
    if (saved && current === CLOSED) {
      gridViewStore.setState(saved, true)
    } else if (saved) {
      gridViewStore.setState(
        {
          ...(current.columns.length > 0 ? current : saved),
          laterByWorkspaceId: { ...saved.laterByWorkspaceId, ...current.laterByWorkspaceId }
        },
        true
      )
    }
    hydrated = true
    gridViewHydrationStore.setState({ hydrated: true })
    // Only a view built before the load answered differs from the file; an unchanged one is not rewritten.
    if (gridViewStore.getState() !== (saved ?? CLOSED)) {
      saveGridView(gridViewStore.getState())
    }
  })
}

/** Starts the view with the active workspace beside the added one; false when the view is full, true to open it. */
export function addWorkspaceToGridView(
  workspaceId: string,
  activeWorkspaceId: string | null,
  executionHostId?: ExecutionHostId
): boolean {
  if (!canUseGridView()) {
    return false
  }
  const state = gridViewStore.getState()
  let columns = state.columns
  const hosts: Record<string, ExecutionHostId> = { ...state.hostByWorkspaceId }
  if (columns.length === 0 && activeWorkspaceId && activeWorkspaceId !== workspaceId) {
    columns = [[activeWorkspaceId]]
    const activeHost = useAppStore.getState().activeWorkspaceExecutionHostId
    if (activeHost) {
      hosts[activeWorkspaceId] = activeHost
    }
  }
  const next = addToGridView(columns, workspaceId)
  if (!next) {
    return false
  }
  // A view of one cell is just the normal layout (and is not restored): open the workspace alone.
  if (gridViewWorkspaceIds(next).length < 2) {
    return true
  }
  if (executionHostId) {
    hosts[workspaceId] = executionHostId
  }
  gridViewStore.setState({
    columns: next,
    focused: false,
    hostByWorkspaceId: keepHosts(hosts, next)
  })
  return true
}

export function setGridViewColumns(columns: GridViewColumns): void {
  const { hostByWorkspaceId } = gridViewStore.getState()
  gridViewStore.setState({
    columns,
    focused: false,
    hostByWorkspaceId: keepHosts(hostByWorkspaceId, columns)
  })
}

/** Removes a cell; a view left with one cell ends, since one cell is just the normal layout. */
export function removeWorkspaceFromGridView(workspaceId: string): void {
  const state = gridViewStore.getState()
  const columns = removeFromGridView(state.columns, workspaceId)
  if (gridViewWorkspaceIds(columns).length < 2) {
    closeGridView()
    return
  }
  gridViewStore.setState({
    columns,
    hostByWorkspaceId: keepHosts(state.hostByWorkspaceId, columns)
  })
}

/** Ends the view; later tags are the workspaces', not the view's, so they stay. */
export function closeGridView(): void {
  gridViewStore.setState({
    ...CLOSED,
    laterByWorkspaceId: gridViewStore.getState().laterByWorkspaceId
  })
}

export function hasGridView(): boolean {
  return gridViewStore.getState().columns.length > 0
}

/** Shows the active workspace alone; remembers the grid cell to go back to. */
export function enterGridViewFocus(activeWorkspaceId: string | null): void {
  const state = gridViewStore.getState()
  if (state.columns.length === 0) {
    return
  }
  gridViewStore.setState({
    focused: true,
    returnWorkspaceId: inGrid(state.columns, activeWorkspaceId)
      ? activeWorkspaceId
      : state.returnWorkspaceId
  })
}

/** Leaves focus mode; returns the workspace to activate when the active one is not in the view. */
export function leaveGridViewFocus(activeWorkspaceId: string | null): string | null {
  const state = gridViewStore.getState()
  gridViewStore.setState({ focused: false })
  if (inGrid(state.columns, activeWorkspaceId)) {
    return null
  }
  return inGrid(state.columns, state.returnWorkspaceId)
    ? state.returnWorkspaceId
    : (state.columns[0]?.[0] ?? null)
}

function selectGridViewState(state: GridViewState): GridViewState {
  return state
}

/** The store holds only grid state, and every setState replaces it, so the whole object is the snapshot. */
export function useGridViewState(): GridViewState {
  return useStore(gridViewStore, selectGridViewState)
}

export function useGridViewColumns(): GridViewColumns {
  return useStore(gridViewStore, (state) => state.columns)
}

export function useShownGridColumns(): GridViewColumns | null {
  const state = useGridViewState()
  const activeWorkspaceId = useAppStoreKey('activeWorktreeId')
  return shownGridColumns(state, activeWorkspaceId)
}

/** The grid on screen, one of its cells alone (focus mode, or another view open), or no grid. */
export function gridViewScreen(
  state: GridViewState,
  activeWorkspaceId: string | null,
  activeView: string
): GridViewScreen {
  // Off outside the workbench (Settings, tasks): those chords belong to that page, its shortcut recorder too.
  if (state.columns.length === 0 || activeView !== 'terminal') {
    return 'none'
  }
  return shownGridColumns(state, activeWorkspaceId) ? 'grid' : 'focus'
}

export function useGridViewScreen(): GridViewScreen {
  const state = useGridViewState()
  const activeWorkspaceId = useAppStoreKey('activeWorktreeId')
  const activeView = useAppStoreKey('activeView')
  return gridViewScreen(state, activeWorkspaceId, activeView)
}

export function useIsGridViewShown(): boolean {
  const activeView = useAppStoreKey('activeView')
  return useShownGridColumns() !== null && activeView === 'terminal'
}

export function useShownWorkspaceIds(activeWorkspaceId: string | null): ReadonlySet<string> {
  const state = useGridViewState()
  return useMemo(
    () => new Set(getShownWorkspaceIds(state, activeWorkspaceId)),
    [state, activeWorkspaceId]
  )
}

/** A chat message the user sent is acting on its workspace: that workspace's later tag is done. */
export function clearLaterForChatSession(sessionId: string): void {
  const { laterByWorkspaceId } = gridViewStore.getState()
  if (Object.keys(laterByWorkspaceId).length === 0) {
    return
  }
  const { unifiedTabsByWorktree } = useAppStore.getState()
  for (const workspaceId of Object.keys(laterByWorkspaceId)) {
    if (unifiedTabsByWorktree[workspaceId]?.some((tab) => tab.entityId === sessionId)) {
      clearWorkspaceLater(workspaceId)
    }
  }
}
