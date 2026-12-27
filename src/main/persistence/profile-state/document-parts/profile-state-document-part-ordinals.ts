export const PROFILE_STATE_PART_ORDINAL_GAP = 65_536
export const PROFILE_STATE_PART_INTERIOR_STEP = 1024
const ORDINAL_GAP = PROFILE_STATE_PART_ORDINAL_GAP
const REBALANCE_TARGET_STEP = PROFILE_STATE_PART_INTERIOR_STEP
// Legacy 1024-gap databases cannot reach 1024/slot in any finite window after insertions; accept >=256 once expanded.
const LEGACY_REBALANCE_WINDOW_CAP = 16
const LEGACY_REBALANCE_MIN_STEP = 256

/**
 * Order-preserving ordinals that reuse as many existing values as possible, so inserting,
 * removing or moving one key rewrites only that key's row instead of renumbering the rest.
 * Keeps the longest run of keys whose previous ordinals are already increasing and spreads
 * the others into the gaps between them, locally rebalancing a small window if a gap closes.
 */
export function assignProfileStatePartOrdinals(
  keys: readonly string[],
  previous: ReadonlyMap<string, number>
): number[] {
  const kept = keepLongestIncreasing(keys.map((key) => previous.get(key)))
  const ordinals: number[] = Array.from({ length: keys.length }, () => 0)
  let index = 0
  while (index < keys.length) {
    if (kept[index] !== undefined) {
      ordinals[index] = kept[index]!
      index++
      continue
    }
    let end = index
    while (end < keys.length && kept[end] === undefined) {
      end++
    }
    const count = end - index
    const low = index > 0 ? ordinals[index - 1]! : undefined
    const high = end < keys.length ? kept[end]! : undefined
    if (low !== undefined && high !== undefined) {
      const step = Math.min(
        PROFILE_STATE_PART_INTERIOR_STEP,
        Math.floor((high - low) / (count + 1))
      )
      if (step >= 1) {
        for (let offset = 0; offset < count; offset++) {
          ordinals[index + offset] = low + step * (offset + 1)
        }
        index = end
        continue
      }
      const nextIndex = rebalanceOrdinalWindow(ordinals, kept, index, end)
      if (nextIndex === undefined) {
        return keys.map((_, position) => position * ORDINAL_GAP)
      }
      index = nextIndex
      continue
    }
    const start = low ?? (high !== undefined ? high - (count + 1) * ORDINAL_GAP : -ORDINAL_GAP)
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(start + ORDINAL_GAP * count)) {
      return keys.map((_, position) => position * ORDINAL_GAP)
    }
    for (let offset = 0; offset < count; offset++) {
      ordinals[index + offset] = start + ORDINAL_GAP * (offset + 1)
    }
    index = end
  }
  return ordinals
}

/** Expand a local window around a closed gap so rebalancing touches O(window) rows, not the whole domain. */
function rebalanceOrdinalWindow(
  ordinals: number[],
  kept: readonly (number | undefined)[],
  index: number,
  end: number
): number | undefined {
  let winStart = index
  let winEnd = end
  let radius = 1
  for (;;) {
    winStart = Math.max(0, winStart - radius)
    winEnd = Math.min(ordinals.length, winEnd + radius)
    while (winEnd < ordinals.length && kept[winEnd] === undefined) {
      winEnd++
    }
    const leftBound = winStart > 0 ? ordinals[winStart - 1]! : undefined
    const rightBound = winEnd < ordinals.length ? kept[winEnd]! : undefined
    const winCount = winEnd - winStart
    const targetStep =
      winCount >= LEGACY_REBALANCE_WINDOW_CAP ? LEGACY_REBALANCE_MIN_STEP : REBALANCE_TARGET_STEP
    if (
      leftBound === undefined ||
      rightBound === undefined ||
      rightBound - leftBound >= (winCount + 1) * targetStep
    ) {
      if (leftBound !== undefined && rightBound !== undefined) {
        const step = Math.floor((rightBound - leftBound) / (winCount + 1))
        if (step < 1) {
          return undefined
        }
        for (let offset = 0; offset < winCount; offset++) {
          ordinals[winStart + offset] = leftBound + step * (offset + 1)
        }
        return winEnd
      }
      if (leftBound === undefined && rightBound === undefined) {
        return undefined
      }
      const start = leftBound ?? rightBound! - (winCount + 1) * ORDINAL_GAP
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(start + ORDINAL_GAP * winCount)) {
        return undefined
      }
      for (let offset = 0; offset < winCount; offset++) {
        ordinals[winStart + offset] = start + ORDINAL_GAP * (offset + 1)
      }
      return winEnd
    }
    radius *= 2
  }
}

/** Longest strictly increasing subsequence; other positions become undefined. */
function keepLongestIncreasing(values: readonly (number | undefined)[]): (number | undefined)[] {
  const tails: number[] = []
  const tailIndex: number[] = []
  const parent: number[] = Array.from({ length: values.length }, () => -1)
  values.forEach((value, index) => {
    if (value === undefined) {
      return
    }
    let low = 0
    let high = tails.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (tails[middle]! < value) {
        low = middle + 1
      } else {
        high = middle
      }
    }
    tails[low] = value
    tailIndex[low] = index
    parent[index] = low > 0 ? tailIndex[low - 1]! : -1
  })
  const kept: (number | undefined)[] = Array.from({ length: values.length }, () => undefined)
  let cursor = tailIndex.at(-1) ?? -1
  while (cursor !== -1) {
    kept[cursor] = values[cursor]
    cursor = parent[cursor]!
  }
  return kept
}
