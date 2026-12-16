import {
  GRID_VIEW_MAX_CELLS_PER_COLUMN,
  GRID_VIEW_MAX_COLUMNS,
  type GridViewColumns
} from './grid-view-layout'
import {
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

export type GridViewSnapshot = {
  columns: GridViewColumns
  focused: boolean
  returnWorkspaceId: string | null
  hostByWorkspaceId: Readonly<Record<string, ExecutionHostId>>
  /** Cells tagged "come back later". */
  laterByWorkspaceId: Readonly<Record<string, true>>
}

export function serializeGridView(snapshot: GridViewSnapshot): string {
  return JSON.stringify({
    columns: snapshot.columns,
    focused: snapshot.focused,
    returnWorkspaceId: snapshot.returnWorkspaceId,
    hostByWorkspaceId: snapshot.hostByWorkspaceId,
    later: Object.keys(snapshot.laterByWorkspaceId)
  })
}

/** A saved view, cut back to the limits with duplicates and empty columns dropped; null if unusable. */
export function parseGridView(raw: string | null): GridViewSnapshot | null {
  if (!raw) {
    return null
  }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null || !('columns' in value)) {
    return null
  }
  const record: {
    columns?: unknown
    focused?: unknown
    returnWorkspaceId?: unknown
    hostByWorkspaceId?: unknown
    later?: unknown
  } = value
  if (!Array.isArray(record.columns)) {
    return null
  }
  const seen = new Set<string>()
  const columns: string[][] = []
  for (const column of record.columns) {
    if (!Array.isArray(column) || columns.length === GRID_VIEW_MAX_COLUMNS) {
      continue
    }
    const cells: string[] = []
    for (const id of column) {
      if (typeof id === 'string' && id && !seen.has(id)) {
        if (cells.length < GRID_VIEW_MAX_CELLS_PER_COLUMN) {
          seen.add(id)
          cells.push(id)
        }
      }
    }
    if (cells.length > 0) {
      columns.push(cells)
    }
  }
  if (seen.size < 2) {
    return null
  }
  const returnWorkspaceId =
    typeof record.returnWorkspaceId === 'string' && seen.has(record.returnWorkspaceId)
      ? record.returnWorkspaceId
      : null
  const hostByWorkspaceId: Record<string, ExecutionHostId> = {}
  if (typeof record.hostByWorkspaceId === 'object' && record.hostByWorkspaceId !== null) {
    for (const [id, host] of Object.entries(record.hostByWorkspaceId)) {
      const hostId = typeof host === 'string' ? normalizeExecutionHostId(host) : null
      if (hostId && seen.has(id)) {
        hostByWorkspaceId[id] = hostId
      }
    }
  }
  const laterByWorkspaceId: Record<string, true> = {}
  if (Array.isArray(record.later)) {
    for (const id of record.later) {
      if (typeof id === 'string' && seen.has(id)) {
        laterByWorkspaceId[id] = true
      }
    }
  }
  return {
    columns,
    focused: record.focused === true,
    returnWorkspaceId,
    hostByWorkspaceId,
    laterByWorkspaceId
  }
}

function gridViewStateApi(): NonNullable<typeof window.api.gridViewState> | null {
  return (typeof window === 'undefined' ? undefined : window.api?.gridViewState) ?? null
}

/** The view this profile saved, through the desktop's main process; null off desktop. */
export async function loadSavedGridView(): Promise<GridViewSnapshot | null> {
  const api = gridViewStateApi()
  return api ? parseGridView(await api.read().catch(() => null)) : null
}

export function saveGridView(snapshot: GridViewSnapshot): void {
  void gridViewStateApi()
    ?.write(snapshot.columns.length > 0 ? serializeGridView(snapshot) : null)
    .catch(() => false)
}
