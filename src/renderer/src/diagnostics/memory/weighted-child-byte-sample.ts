import { BYTES_OBJECT_BASE, BYTES_SLOT, shallowBytes } from './heap-value-costs'

// Under >=60% heap pressure, cap work with a first-window sample; avoid stringify or allocations beyond that window.
export const SAMPLE_TARGET = 16
// Heaviest children walked exactly, on top of the evenly spread sample.
const HEAVY_SAMPLE_TARGET = 4
const SAMPLE_WINDOW = 1024
const OBJECT_PROBE_KEYS = 8
const OBJECT_PROBE_WINDOW = 128

export type SampleBudget = {
  nodesLeft: number
  probesLeft: number
  budgetHit: boolean
}

/** Calls `visit` per child in order until it returns false; `weighing` marks the first of the two passes. */
export type ChildReader = (visit: (child: unknown) => boolean, weighing: boolean) => void

/**
 * Children differ by orders of magnitude (one repo owns most worktrees), so a mean over a few of
 * them swings with which ones were picked. Walk the heaviest exactly and scale the rest by weight.
 */
export function estimateChildrenBytes(
  count: number,
  readChildren: ChildReader,
  estimateChild: (child: unknown) => number,
  budget: SampleBudget
): number {
  const windowLength = Math.min(count, SAMPLE_WINDOW)
  const stride = Math.max(1, Math.floor(windowLength / SAMPLE_TARGET))
  const heavyIndexes: number[] = []
  const heavyWeights: number[] = []
  let windowWeight = 0
  let probedObjects = 0
  let probedWeight = 0
  let unprobedObjects = 0
  let lastProbedIndex = -1
  let visited = 0
  readChildren((child) => {
    let weight = shallowBytes(child)
    if (weight === null) {
      if (probedObjects < OBJECT_PROBE_WINDOW && budget.probesLeft > 0) {
        budget.probesLeft -= OBJECT_PROBE_KEYS
        weight = probeObjectBytes(child)
        probedObjects += 1
        probedWeight += weight
        lastProbedIndex = visited
      } else {
        unprobedObjects += 1
      }
    }
    if (weight !== null) {
      windowWeight += weight
      trackHeaviest(heavyIndexes, heavyWeights, visited, weight)
    }
    visited += 1
    return visited < windowLength
  }, true)
  if (visited === 0) {
    return 0
  }
  // Objects past the probe budget take the mean probed weight, keeping every weight in one unit.
  const unprobedWeight = probedObjects > 0 ? probedWeight / probedObjects : BYTES_OBJECT_BASE
  windowWeight += unprobedObjects * unprobedWeight

  let heavyBytes = 0
  let heavyWeight = 0
  let restBytes = 0
  let restWeight = 0
  let index = 0
  readChildren((child) => {
    const heavyAt = heavyIndexes.indexOf(index)
    if (heavyAt !== -1 || index % stride === 0) {
      if (budget.nodesLeft <= 0) {
        budget.budgetHit = true
        return false
      }
      const bytes = estimateChild(child)
      if (heavyAt !== -1) {
        heavyBytes += bytes
        heavyWeight += heavyWeights[heavyAt]
      } else {
        restBytes += bytes
        restWeight +=
          shallowBytes(child) ??
          (index <= lastProbedIndex ? probeObjectBytes(child) : unprobedWeight)
      }
    }
    index += 1
    return index < visited
  }, false)
  const restScale = restWeight > 0 ? restBytes / restWeight : 1
  const windowBytes = heavyBytes + restScale * Math.max(0, windowWeight - heavyWeight)
  return Math.round((windowBytes / visited) * count)
}

function trackHeaviest(indexes: number[], weights: number[], index: number, weight: number): void {
  let at = weights.length
  while (at > 0 && weights[at - 1] < weight) {
    at -= 1
  }
  if (at >= HEAVY_SAMPLE_TARGET) {
    return
  }
  indexes.splice(at, 0, index)
  weights.splice(at, 0, weight)
  if (weights.length > HEAVY_SAMPLE_TARGET) {
    indexes.pop()
    weights.pop()
  }
}

/** One level of an object's fields, so a wrapper around a big array weighs as the array does. */
function probeObjectBytes(value: unknown): number {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callers pass only what shallowBytes returned null for, a non-null object.
  const record = value as Record<string, unknown>
  let bytes = BYTES_OBJECT_BASE
  let probed = 0
  try {
    for (const key in record) {
      if (probed >= OBJECT_PROBE_KEYS) {
        break
      }
      probed += 1
      if (Object.hasOwn(record, key)) {
        bytes += BYTES_SLOT + (shallowBytes(record[key]) ?? BYTES_OBJECT_BASE)
      }
    }
  } catch {
    // A throwing getter leaves this child at the weight read so far.
  }
  return bytes
}
