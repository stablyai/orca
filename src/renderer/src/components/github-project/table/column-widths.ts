// Keep cosmetic widths per device in localStorage; frozen columns use pixels, later columns use fr weights.
import type { GitHubProjectField } from '../../../../../shared/github/projects/project-types'

const STORAGE_KEY = 'orca.githubProject.columnWidths'

export const DEFAULT_TITLE_WIDTH = 360
export const DEFAULT_FIELD_WIDTH = 140
export const ACTION_COLUMN_WIDTH = 80
export const MIN_COLUMN_WIDTH = 60

type FieldWidths = Record<string, number>
type WidthMap = Record<string, FieldWidths>
export type ColumnLayout = { widths: FieldWidths; minimum?: FieldWidths }

function readMap(): WidthMap {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return {}
    }
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as WidthMap) : {}
  } catch {
    return {}
  }
}

function writeMap(map: WidthMap): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map))
  } catch {
    // localStorage may be disabled — widths just won't persist this session.
  }
}

// View keys contain a literal ':' between the project and view IDs.
function minimumKey(scopeKey: string): string {
  return `minimum.${encodeURIComponent(scopeKey)}`
}

export function loadColumnWidths(scopeKey: string): ColumnLayout {
  const map = readMap()
  return { widths: map[scopeKey] ?? {}, minimum: map[minimumKey(scopeKey)] }
}

export function saveColumnWidths(scopeKey: string, { widths, minimum }: ColumnLayout): void {
  const map = readMap()
  const key = minimumKey(scopeKey)
  map[scopeKey] = widths
  if (minimum) {
    map[key] = minimum
  } else {
    delete map[key]
  }
  writeMap(map)
}

export function defaultWidthFor(field: GitHubProjectField): number {
  return field.dataType === 'TITLE' ? DEFAULT_TITLE_WIDTH : DEFAULT_FIELD_WIDTH
}

export function resolveWidth(
  field: GitHubProjectField,
  columnIndex: number,
  widths: Readonly<Record<string, number>>
): number {
  const stored = widths[field.id]
  if (Number.isFinite(stored) && stored > 0) {
    // Hiding a column can promote a flexible track to one of the two frozen pixel tracks.
    return columnIndex < 2 ? Math.max(MIN_COLUMN_WIDTH, Math.round(stored)) : stored
  }
  return defaultWidthFor(field)
}

// Grid lines can move by a fraction of a pixel after a round trip through fr.
const SUBPIXEL_TOLERANCE = 0.05

export type ColumnPair = {
  fieldId: string
  nextFieldId: string
  columnIndex: number
  pxA: number
  pxB: number
  widthA: number
  widthB: number
}

export type ResizeColumnPair = (pair: ColumnPair, delta: number) => void

export function resizeColumns(
  layout: ColumnLayout,
  { fieldId: a, nextFieldId: b, columnIndex, pxA, pxB, widthA, widthB }: ColumnPair,
  delta: number
): ColumnLayout {
  const total = pxA + pxB
  if (total <= MIN_COLUMN_WIDTH * 2) {
    return layout
  }
  const left = Math.max(MIN_COLUMN_WIDTH, Math.min(total - MIN_COLUMN_WIDTH, pxA + delta))
  const right = total - left
  const widths = { ...layout.widths }
  if (columnIndex < 2) {
    widths[a] = Math.round(left)
    if (columnIndex === 0) {
      widths[b] = Math.round(total) - widths[a]
    }
    return { widths }
  }
  // The unclamped track gives the pixel scale. Both visible widths must still add up to the same total.
  const scale =
    pxA === MIN_COLUMN_WIDTH || pxB === MIN_COLUMN_WIDTH
      ? Math.min(pxA / widthA, pxB / widthB)
      : total / (widthA + widthB)
  // CSS can hide some of a column's weight at its minimum. Retain it across gestures on this pair.
  if (total - (widthA + widthB) * scale > SUBPIXEL_TOLERANCE) {
    widths[a] = left === pxA ? widthA : left / scale
    widths[b] = right === pxB ? widthB : right / scale
    return { widths, minimum: { [a]: widthA, [b]: widthB } }
  }
  // Transfer the same fraction in both directions without accumulating browser rounding.
  const shift = (left - pxA) * ((widthA + widthB) / total)
  widths[a] = widthA + shift
  widths[b] = widthB - shift
  const { minimum } = layout
  const beforeA = minimum?.[a]
  const beforeB = minimum?.[b]
  if (
    beforeA === undefined ||
    beforeB === undefined ||
    beforeA <= 0 ||
    beforeB <= 0 ||
    !Number.isFinite(beforeA) ||
    !Number.isFinite(beforeB)
  ) {
    return { widths }
  }
  if (
    (left - MIN_COLUMN_WIDTH < SUBPIXEL_TOLERANCE &&
      beforeA <= widths[a] &&
      Math.abs(beforeB * scale - right) < SUBPIXEL_TOLERANCE) ||
    (right - MIN_COLUMN_WIDTH < SUBPIXEL_TOLERANCE &&
      beforeB <= widths[b] &&
      Math.abs(beforeA * scale - left) < SUBPIXEL_TOLERANCE)
  ) {
    widths[a] = beforeA
    widths[b] = beforeB
  }
  return { widths, minimum }
}
