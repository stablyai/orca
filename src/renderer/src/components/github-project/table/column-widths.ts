// Keep cosmetic widths per device in localStorage; frozen columns use pixels, later columns use fr weights.
import type { GitHubProjectField } from '../../../../../shared/github/projects/project-types'

const STORAGE_KEY = 'orca.githubProject.columnWidths'

export const DEFAULT_TITLE_WIDTH = 360
export const DEFAULT_FIELD_WIDTH = 140
export const ACTION_COLUMN_WIDTH = 80
export const MIN_COLUMN_WIDTH = 60

type FieldWidths = Record<string, number>
type MinimumPair = {
  fieldId: string
  nextFieldId: string
  beforeA: number
  beforeB: number
  savedA: number
  savedB: number
}
type WidthMap = Record<string, FieldWidths | MinimumPair[]>
export type ColumnLayout = { widths: FieldWidths; minimum?: MinimumPair[] }

function readMap(): WidthMap {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return {}
    }
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as WidthMap)
      : {}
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

function isPositiveWidth(value: number): boolean {
  return Number.isFinite(value) && value > 0
}

export function loadColumnWidths(scopeKey: string): ColumnLayout {
  const map = readMap()
  const value = map[scopeKey]
  const widths = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const pairs = map[minimumKey(scopeKey)]
  // Older versions write the widths alone. Ignore stale history for any pair they changed.
  const minimum = Array.isArray(pairs)
    ? pairs.filter(
        (p) =>
          p &&
          typeof p.fieldId === 'string' &&
          typeof p.nextFieldId === 'string' &&
          p.fieldId !== p.nextFieldId &&
          [p.beforeA, p.beforeB, p.savedA, p.savedB].every(isPositiveWidth) &&
          p.savedA === widths[p.fieldId] &&
          p.savedB === widths[p.nextFieldId]
      )
    : []
  return { widths, minimum }
}

export function saveColumnWidths(scopeKey: string, { widths, minimum }: ColumnLayout): void {
  const map = readMap()
  const key = minimumKey(scopeKey)
  map[scopeKey] = widths
  if (minimum?.length) {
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
  if (isPositiveWidth(stored)) {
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
  const changed = (fieldId: string): boolean =>
    fieldId === a || (columnIndex !== 1 && fieldId === b)
  const minimum = (layout.minimum ?? []).filter(
    (p) => !changed(p.fieldId) && !changed(p.nextFieldId)
  )
  if (columnIndex < 2) {
    widths[a] = Math.round(left)
    if (columnIndex === 0) {
      widths[b] = Math.round(total) - widths[a]
    }
    return { widths, minimum }
  }
  // The unclamped track gives the pixel scale. Both visible widths must still add up to the same total.
  const scale =
    pxA === MIN_COLUMN_WIDTH || pxB === MIN_COLUMN_WIDTH
      ? Math.min(pxA / widthA, pxB / widthB)
      : total / (widthA + widthB)
  // CSS can hide some of a column's weight at its minimum. Retain it across gestures on this pair.
  const previous = layout.minimum?.find((p) => p.fieldId === a && p.nextFieldId === b)
  let beforeA = previous?.beforeA
  let beforeB = previous?.beforeB
  if (total - (widthA + widthB) * scale > SUBPIXEL_TOLERANCE) {
    beforeA = widthA
    beforeB = widthB
    widths[a] = left === pxA ? widthA : left / scale
    widths[b] = right === pxB ? widthB : right / scale
  } else {
    // Transfer the same fraction in both directions without accumulating browser rounding.
    const shift = (left - pxA) * ((widthA + widthB) / total)
    widths[a] = widthA + shift
    widths[b] = widthB - shift
    if (
      beforeA !== undefined &&
      beforeB !== undefined &&
      ((left - MIN_COLUMN_WIDTH < SUBPIXEL_TOLERANCE &&
        beforeA <= widths[a] &&
        Math.abs(beforeB * scale - right) < SUBPIXEL_TOLERANCE) ||
        (right - MIN_COLUMN_WIDTH < SUBPIXEL_TOLERANCE &&
          beforeB <= widths[b] &&
          Math.abs(beforeA * scale - left) < SUBPIXEL_TOLERANCE))
    ) {
      widths[a] = beforeA
      widths[b] = beforeB
    }
  }
  if (beforeA !== undefined && beforeB !== undefined) {
    minimum.push({
      fieldId: a,
      nextFieldId: b,
      beforeA,
      beforeB,
      savedA: widths[a],
      savedB: widths[b]
    })
  }
  return { widths, minimum }
}
