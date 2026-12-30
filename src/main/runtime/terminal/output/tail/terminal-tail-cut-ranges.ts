export type RetainedCutRange = { start: number; end: number }

export const EMPTY_CUT_RANGES: readonly RetainedCutRange[] = []
export const EMPTY_CUT_RANGE_MAP: ReadonlyMap<number, readonly RetainedCutRange[]> = new Map()

export function prefixCutRanges(length: number): readonly RetainedCutRange[] {
  return length > 0 ? [{ start: 0, end: length }] : EMPTY_CUT_RANGES
}

export function clipCutRanges(
  ranges: readonly RetainedCutRange[],
  length: number
): readonly RetainedCutRange[] {
  if (ranges.length === 0 || length <= 0) {
    return EMPTY_CUT_RANGES
  }
  const next: RetainedCutRange[] = []
  for (const range of ranges) {
    const start = Math.max(0, range.start)
    const end = Math.min(length, range.end)
    if (end > start) {
      next.push({ start, end })
    }
  }
  return next.length > 0 ? next : EMPTY_CUT_RANGES
}

export function cutRangesEqual(
  left: readonly RetainedCutRange[],
  right: readonly RetainedCutRange[]
): boolean {
  if (left === right) {
    return true
  }
  if (left.length !== right.length) {
    return false
  }
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!
    const b = right[index]!
    if (a.start !== b.start || a.end !== b.end) {
      return false
    }
  }
  return true
}
