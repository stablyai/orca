import { BYTES_OBJECT_BASE, BYTES_SLOT, collectionTableBytes, leafBytes } from './heap-value-costs'

export const SAMPLE_TARGET = 16
// Heaviest children walked on top of the evenly spread sample.
const HEAVY_SAMPLE_TARGET = 4
// Near an OOM the census must stay cheap: only this many children of a collection are weighed.
export const SAMPLE_WINDOW = 1024
const OBJECT_PROBE_KEYS = 8
const LEAF = -1
const UNPROBED = -2

export type SampleBudget = {
  nodesLeft: number
  probesLeft: number
  budgetHit: boolean
}

/**
 * Children differ by orders of magnitude (one repo owns most worktrees), so a mean over a few of
 * them swings with which ones were picked. Leaves are summed, the heaviest collections are walked,
 * and the remaining collections scale a spread sample by weight. `count` may exceed the window.
 */
export function estimateChildrenBytes(
  window: ArrayLike<unknown>,
  windowLength: number,
  count: number,
  estimateChild: (child: unknown) => number,
  budget: SampleBudget
): number {
  if (windowLength === 0) {
    return 0
  }
  const weights = new Float64Array(windowLength)
  const heavyIndexes: number[] = []
  const heavyWeights: number[] = []
  const heavyLeafIndexes: number[] = []
  const heavyLeafBytes: number[] = []
  let leafTotal = 0
  let nested = 0
  let nestedWeight = 0
  let probed = 0
  let probedWeight = 0
  for (let index = 0; index < windowLength; index += 1) {
    const weight = weigh(window[index], budget)
    weights[index] = weight
    if (weight === LEAF) {
      const bytes = readLeafBytes(window[index])
      leafTotal += bytes
      trackHeaviest(heavyLeafIndexes, heavyLeafBytes, index, bytes)
      continue
    }
    nested += 1
    if (weight === UNPROBED) {
      continue
    }
    nestedWeight += weight
    if (collectionTableBytes(window[index]) === null) {
      probed += 1
      probedWeight += weight
    }
    trackHeaviest(heavyIndexes, heavyWeights, index, weight)
  }
  // Objects past the probe budget take the mean probed weight, keeping every weight in one unit.
  const unprobedWeight = probed > 0 ? probedWeight / probed : BYTES_OBJECT_BASE
  const stride = Math.max(1, Math.floor(nested / SAMPLE_TARGET))
  let heavyBytes = 0
  let heavyWeight = 0
  let heavyCount = 0
  let restBytes = 0
  let restWeight = 0
  let ordinal = 0
  for (let index = 0; index < windowLength; index += 1) {
    const weight = weights[index]
    if (weight === LEAF) {
      continue
    }
    if (weight === UNPROBED) {
      nestedWeight += unprobedWeight
    }
    const heavyAt = heavyIndexes.indexOf(index)
    const spread = ordinal % stride === 0
    ordinal += 1
    if (heavyAt === -1 && !spread) {
      continue
    }
    if (budget.nodesLeft <= 0) {
      budget.budgetHit = true
      continue
    }
    const bytes = estimateGuarded(estimateChild, window[index])
    if (heavyAt !== -1) {
      heavyBytes += bytes
      heavyWeight += weight
      heavyCount += 1
    } else {
      restBytes += bytes
      // Why re-probe: a giant counted at the mean weight would inflate the scale for every sibling.
      restWeight += weight === UNPROBED ? probeObjectBytes(window[index]) : weight
    }
  }
  const restScale = restWeight > 0 ? restBytes / restWeight : 1
  const restWindowBytes = leafTotal + restScale * Math.max(0, nestedWeight - heavyWeight)
  // Why apart: the heaviest are outliers, so only the others stand for children past the window.
  let outlierLeafBytes = 0
  for (const bytes of heavyLeafBytes) {
    outlierLeafBytes += bytes
  }
  const typicalCount = windowLength - heavyCount - heavyLeafBytes.length
  const perTypicalChild =
    typicalCount > 0 ? Math.max(0, restWindowBytes - outlierLeafBytes) / typicalCount : 0
  return Math.round(heavyBytes + restWindowBytes + perTypicalChild * (count - windowLength))
}

/** LEAF, UNPROBED, or a collection's shallow weight. A child that throws on inspection weighs nothing. */
function weigh(child: unknown, budget: SampleBudget): number {
  try {
    if (leafBytes(child) !== null) {
      return LEAF
    }
    const table = collectionTableBytes(child)
    if (table !== null) {
      return table
    }
  } catch {
    return LEAF
  }
  if (budget.probesLeft <= 0) {
    return UNPROBED
  }
  budget.probesLeft -= OBJECT_PROBE_KEYS
  return probeObjectBytes(child)
}

function readLeafBytes(child: unknown): number {
  try {
    return leafBytes(child) ?? 0
  } catch {
    return 0
  }
}

function estimateGuarded(estimateChild: (child: unknown) => number, child: unknown): number {
  // Why: one revoked proxy among a thousand rows must not drop the slice from the report.
  try {
    return estimateChild(child)
  } catch {
    return 0
  }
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callers pass only non-null objects that are not arrays, Maps, Sets or buffer views.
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
        const field = record[key]
        bytes += BYTES_SLOT + (leafBytes(field) ?? collectionTableBytes(field) ?? BYTES_OBJECT_BASE)
      }
    }
  } catch {
    // A throwing getter leaves this child at the weight read so far.
  }
  return bytes
}
