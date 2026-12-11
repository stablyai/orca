/** Columns of workspace ids, left to right; each column's cells top to bottom. */
export type GridViewColumns = readonly (readonly string[])[]

export const GRID_VIEW_MAX_COLUMNS = 4
export const GRID_VIEW_MAX_CELLS_PER_COLUMN = 3

export type GridViewCellRect = {
  workspaceId: string
  /** Fractions of the grid area, 0..1. */
  left: number
  top: number
  width: number
  height: number
}

export function gridViewWorkspaceIds(columns: GridViewColumns): string[] {
  return columns.flat()
}

/** Adds a new column while there is room, else fills the first column with a free cell; null when full. */
export function addToGridView(
  columns: GridViewColumns,
  workspaceId: string
): GridViewColumns | null {
  if (columns.some((column) => column.includes(workspaceId))) {
    return columns
  }
  if (columns.length < GRID_VIEW_MAX_COLUMNS) {
    return [...columns, [workspaceId]]
  }
  const index = columns.findIndex((column) => column.length < GRID_VIEW_MAX_CELLS_PER_COLUMN)
  if (index === -1) {
    return null
  }
  return columns.map((column, i) => (i === index ? [...column, workspaceId] : column))
}

export function removeFromGridView(columns: GridViewColumns, workspaceId: string): GridViewColumns {
  return columns
    .map((column) => column.filter((id) => id !== workspaceId))
    .filter((column) => column.length > 0)
}

/** Equal-width columns; equal-height cells within each column. */
export function layoutGridView(columns: GridViewColumns): GridViewCellRect[] {
  const width = 1 / columns.length
  return columns.flatMap((column, columnIndex) =>
    column.map((workspaceId, cellIndex) => ({
      workspaceId,
      left: columnIndex * width,
      top: cellIndex / column.length,
      width,
      height: 1 / column.length
    }))
  )
}

export type GridViewDropSide = 'left' | 'right' | 'top' | 'bottom'

/** Sides of a cell that can take a new workspace: left/right add a column, top/bottom a cell. */
export function gridViewDropSides(columns: GridViewColumns, anchorId: string): GridViewDropSide[] {
  const column = columns.find((cells) => cells.includes(anchorId))
  if (!column) {
    return []
  }
  return [
    ...(columns.length < GRID_VIEW_MAX_COLUMNS ? (['left', 'right'] as const) : []),
    ...(column.length < GRID_VIEW_MAX_CELLS_PER_COLUMN ? (['top', 'bottom'] as const) : [])
  ]
}

/** Places a workspace beside the anchor cell, moving it if it is already in the view; null past the limits. */
export function insertIntoGridView(
  columns: GridViewColumns,
  workspaceId: string,
  anchorId: string,
  side: GridViewDropSide
): GridViewColumns | null {
  if (workspaceId === anchorId) {
    return null
  }
  const rest = columns
    .map((column) => column.filter((id) => id !== workspaceId))
    .filter((column) => column.length > 0)
  if (!gridViewDropSides(rest, anchorId).includes(side)) {
    return null
  }
  const columnIndex = rest.findIndex((column) => column.includes(anchorId))
  if (side === 'left' || side === 'right') {
    const at = side === 'left' ? columnIndex : columnIndex + 1
    return [...rest.slice(0, at), [workspaceId], ...rest.slice(at)]
  }
  return rest.map((column, index) => {
    if (index !== columnIndex) {
      return column
    }
    const at = column.indexOf(anchorId) + (side === 'top' ? 0 : 1)
    return [...column.slice(0, at), workspaceId, ...column.slice(at)]
  })
}

/** Cell numbers row by row, left to right; a cell's row is set by its top edge. */
export function numberGridViewCells(rects: readonly GridViewCellRect[]): Map<string, number> {
  const ordered = [...rects].sort((a, b) => Math.round((a.top - b.top) * 1e6) || a.left - b.left)
  return new Map(ordered.map((rect, index) => [rect.workspaceId, index + 1]))
}

/**
 * The cell beside one: up/down within its column; left/right the next column's cell nearest its
 * vertical centre (the upper one on a tie). Null at an edge.
 */
export function gridViewNeighbour(
  columns: GridViewColumns,
  workspaceId: string,
  direction: 'left' | 'right' | 'up' | 'down'
): string | null {
  const columnIndex = columns.findIndex((column) => column.includes(workspaceId))
  if (columnIndex === -1) {
    return null
  }
  const column = columns[columnIndex]
  const row = column.indexOf(workspaceId)
  if (direction === 'up' || direction === 'down') {
    return column[direction === 'up' ? row - 1 : row + 1] ?? null
  }
  const next = columns[direction === 'left' ? columnIndex - 1 : columnIndex + 1]
  if (!next) {
    return null
  }
  const centre = (row + 0.5) / column.length
  let best = 0
  for (let i = 1; i < next.length; i += 1) {
    if (
      Math.abs((i + 0.5) / next.length - centre) < Math.abs((best + 0.5) / next.length - centre)
    ) {
      best = i
    }
  }
  return next[best]
}
