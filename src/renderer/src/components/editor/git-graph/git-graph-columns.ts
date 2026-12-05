export type GitGraphColumnKey = 'refs' | 'graph' | 'message' | 'author' | 'date'

export type GitGraphLayout = {
  refs: number
  graph: number
  /** `null` keeps Message fluid (`1fr`) until Message or a column to its right is resized. */
  message: number | null
  author: number
  date: number
  details: number
}

export type ResolvedGitGraphColumnWidths = Record<GitGraphColumnKey, number>

export const GIT_GRAPH_HEADER_HEIGHT = 28
const GIT_GRAPH_ROW_PADDING_X = 12
const GIT_GRAPH_ROW_HORIZONTAL_PADDING = GIT_GRAPH_ROW_PADDING_X * 2
export const GIT_GRAPH_GRAPH_CELL_PADDING_X = 16
export const GIT_GRAPH_DETAILS_MIN_WIDTH = 240
export const GIT_GRAPH_DETAILS_MAX_WIDTH = 640
const GIT_GRAPH_MIN_TABLE_VISIBLE_WIDTH = 360

const GIT_GRAPH_COLUMN_ORDER: readonly GitGraphColumnKey[] = [
  'refs',
  'graph',
  'message',
  'author',
  'date'
]

export const GIT_GRAPH_DEFAULT_LAYOUT: Readonly<GitGraphLayout> = {
  refs: 160,
  graph: 132,
  message: null,
  author: 120,
  date: 100,
  details: 320
}

type ColumnBounds = {
  min: number
  max: number
  step: number
}

const COLUMN_BOUNDS: Record<GitGraphColumnKey, ColumnBounds> = {
  refs: { min: 72, max: 480, step: 12 },
  graph: { min: 44, max: 440, step: 11 },
  message: { min: 200, max: 1200, step: 16 },
  author: { min: 72, max: 320, step: 12 },
  date: { min: 84, max: 320, step: 12 }
}

function clampInt(value: number, min: number, max: number): number {
  const upper = Math.max(min, max)
  return Math.min(upper, Math.max(min, Math.round(value)))
}

export function getGitGraphColumnBounds(
  column: GitGraphColumnKey,
  maxGraphWidth = 132,
  currentWidth?: number
): ColumnBounds {
  const base = COLUMN_BOUNDS[column]
  if (column === 'graph' || column === 'message') {
    const currentMax =
      currentWidth !== undefined && Number.isFinite(currentWidth) ? Math.round(currentWidth) : 0
    const dynamicMax =
      column === 'graph'
        ? Math.max(base.max, Math.round(maxGraphWidth) + GIT_GRAPH_GRAPH_CELL_PADDING_X, currentMax)
        : Math.max(base.max, currentMax)
    return { ...base, max: dynamicMax }
  }
  return base
}

export function clampGitGraphColumnWidth(
  column: GitGraphColumnKey,
  width: number,
  maxGraphWidth = 132,
  currentWidth?: number
): number {
  const { min, max } = getGitGraphColumnBounds(column, maxGraphWidth, currentWidth)
  return clampInt(width, min, max)
}

export function resolveGitGraphColumnWidths(
  layout: GitGraphLayout,
  containerWidth: number
): ResolvedGitGraphColumnWidths {
  const fixedOthers =
    layout.refs + layout.graph + layout.author + layout.date + GIT_GRAPH_ROW_HORIZONTAL_PADDING
  const message =
    layout.message ??
    Math.max(
      COLUMN_BOUNDS.message.min,
      Number.isFinite(containerWidth) && containerWidth > 0
        ? Math.floor(containerWidth - fixedOthers)
        : COLUMN_BOUNDS.message.min
    )
  return {
    refs: layout.refs,
    graph: layout.graph,
    message,
    author: layout.author,
    date: layout.date
  }
}

export function resizeGitGraphColumn(
  layout: GitGraphLayout,
  resolved: ResolvedGitGraphColumnWidths,
  column: GitGraphColumnKey,
  targetWidth: number,
  maxGraphWidth = 132
): GitGraphLayout {
  const nextWidth = clampGitGraphColumnWidth(column, targetWidth, maxGraphWidth, resolved[column])
  if (column === 'refs' || column === 'graph' || column === 'message') {
    return { ...layout, [column]: nextWidth }
  }
  // Pin fluid Message on the left so dragging Author/Date tracks the pointer 1:1 with zero release jump.
  return { ...layout, message: layout.message ?? resolved.message, [column]: nextWidth }
}

export function applyGitGraphAutoFitColumn(
  layout: GitGraphLayout,
  column: GitGraphColumnKey,
  width: number,
  maxGraphWidth = 132
): GitGraphLayout {
  if (column === 'message') {
    return { ...layout, message: clampInt(width, COLUMN_BOUNDS.message.min, 640) }
  }
  return { ...layout, [column]: clampGitGraphColumnWidth(column, width, maxGraphWidth) }
}

export function resetGitGraphColumn(
  layout: GitGraphLayout,
  column: GitGraphColumnKey
): GitGraphLayout {
  if (column === 'message') {
    return { ...layout, message: null }
  }
  return { ...layout, [column]: GIT_GRAPH_DEFAULT_LAYOUT[column] }
}

export function buildGitGraphGridTemplate(layout: GitGraphLayout): string {
  const messageTrack =
    layout.message === null ? `minmax(${COLUMN_BOUNDS.message.min}px,1fr)` : `${layout.message}px`
  return `${layout.refs}px ${layout.graph}px ${messageTrack} ${layout.author}px ${layout.date}px`
}

export function computeGitGraphMinWidth(layout: GitGraphLayout): number {
  return (
    layout.refs +
    layout.graph +
    (layout.message ?? COLUMN_BOUNDS.message.min) +
    layout.author +
    layout.date +
    GIT_GRAPH_ROW_HORIZONTAL_PADDING
  )
}

export function computeGitGraphDividerGuideX(
  resolved: ResolvedGitGraphColumnWidths,
  column: GitGraphColumnKey
): number {
  let offset = GIT_GRAPH_ROW_PADDING_X
  for (const key of GIT_GRAPH_COLUMN_ORDER) {
    offset += resolved[key]
    if (key === column) {
      break
    }
  }
  return offset
}

export function computeGitGraphDetailsMaxWidth(containerWidth: number): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    return GIT_GRAPH_DETAILS_MAX_WIDTH
  }
  return Math.max(
    GIT_GRAPH_DETAILS_MIN_WIDTH,
    Math.min(
      GIT_GRAPH_DETAILS_MAX_WIDTH,
      Math.floor(containerWidth - GIT_GRAPH_MIN_TABLE_VISIBLE_WIDTH)
    )
  )
}

export function clampGitGraphDetailsWidth(
  width: number,
  maxWidth = GIT_GRAPH_DETAILS_MAX_WIDTH
): number {
  return clampInt(width, GIT_GRAPH_DETAILS_MIN_WIDTH, maxWidth)
}
