import { BYTES_OBJECT_BASE, collectionTableBytes, leafBytes } from './heap-value-costs'
import { probeObjectBytes } from './object-weight-probe'

// Odd: an even count would sample one phase only of children that alternate.
export const SAMPLE_TARGET = 17
const HEAVY_SAMPLE_TARGET = 4
const SAMPLE_WINDOW = 1024
const STRIDE_JITTER = 0.618
// A heavy tail (trees of mixed depth) stays under this; a blob on one row is far over it.
const HIDDEN_GIANT_RATIO = 8
// Fewer samples than this (a walk cut short by the budget) cannot tell the two apart.
const HIDDEN_GIANT_MIN_SAMPLES = 8

const LEAF = 0
const TABLE = 1
const PROBED = 2
const UNPROBED = 3

/** Per-slice caps: the census runs near an OOM, so every kind of work it does is counted. */
export type SampleBudget = {
  /** Collections walked into. */
  nodesLeft: number
  /** Children weighed. */
  childrenLeft: number
  /** Keys enumerated while weighing objects. */
  probesLeft: number
  budgetHit: boolean
}

type Heaviest = { indexes: number[]; weights: number[] }

export function sampleWindowCap(budget: SampleBudget): number {
  return Math.min(SAMPLE_WINDOW, Math.max(SAMPLE_TARGET, budget.childrenLeft))
}

function isSpent(budget: SampleBudget): boolean {
  return budget.nodesLeft <= 0 || budget.childrenLeft <= 0
}

/**
 * Children differ by orders of magnitude (one repo owns most worktrees), so a mean over a few of
 * them swings with which ones were picked. Sum the leaves, walk the heaviest collections, and let
 * a spread sample set bytes-per-weight for the rest. `spread` windows cover all of `children`;
 * otherwise `children` is the head of `count`.
 */
export function estimateChildrenBytes(
  children: ArrayLike<unknown>,
  available: number,
  count: number,
  spread: boolean,
  estimateChild: (child: unknown) => number,
  budget: SampleBudget
): number {
  const windowLength = Math.min(available, sampleWindowCap(budget))
  if (!(windowLength > 0) || !(count >= windowLength)) {
    return 0
  }
  budget.childrenLeft -= windowLength
  // Why jittered: a whole-number stride would read one phase only of children that alternate.
  const childAt = (index: number): unknown =>
    children[
      spread && available > windowLength
        ? Math.min(
            available - 1,
            Math.floor(((index + ((index * STRIDE_JITTER) % 1)) * available) / windowLength)
          )
        : index
    ]
  const kinds = new Uint8Array(windowLength)
  const weights = new Float64Array(windowLength)
  const heavy: Heaviest = { indexes: [], weights: [] }
  const heavyLeaves: Heaviest = { indexes: [], weights: [] }
  let leafTotal = 0
  let nested = 0
  let knownWeight = 0
  let probed = 0
  let probedWeight = 0
  let unprobed = 0
  for (let index = 0; index < windowLength; index += 1) {
    weighInto(kinds, weights, index, childAt, budget)
    const weight = weights[index]
    switch (kinds[index]) {
      case LEAF:
        leafTotal += weight
        trackHeaviest(heavyLeaves, index, weight)
        continue
      case UNPROBED:
        nested += 1
        unprobed += 1
        continue
      case PROBED:
        probed += 1
        probedWeight += weight
    }
    nested += 1
    knownWeight += weight
    trackHeaviest(heavy, index, weight)
  }

  // Walked children leave the weighted pool; their bytes are added as measured.
  let walkedBytes = 0
  let walkedWeight = 0
  let walkedCount = 0
  let walkedUnprobed = 0
  let heavyBytes = 0
  let heavyWeight = 0
  let restBytes = 0
  let restWeight = 0
  let sampledUnprobed = 0
  let sampledUnprobedWeight = 0
  let restCount = 0
  let topBytes = 0
  let topWeight = 0
  let topUnprobed = false
  let ordinal = 0
  for (let index = 0; index < windowLength; index += 1) {
    const kind = kinds[index]
    if (kind === LEAF) {
      continue
    }
    const isHeavy = heavy.indexes.includes(index)
    const inSpread =
      ordinal === 0 ||
      Math.floor((ordinal * SAMPLE_TARGET) / nested) !==
        Math.floor(((ordinal - 1) * SAMPLE_TARGET) / nested)
    ordinal += 1
    if (!isHeavy && !inSpread) {
      continue
    }
    if (isSpent(budget)) {
      budget.budgetHit = true
      break
    }
    const child = childAt(index)
    const bytes = estimateGuarded(estimateChild, child)
    // Why re-probe: a giant counted at the mean weight would inflate the scale for every sibling.
    const weight = kind === UNPROBED ? probeObjectBytes(child, null) : weights[index]
    // Why not sampled: a walk cut short by the budget is a floor, not this child's bytes-per-weight.
    if (isHeavy || isSpent(budget)) {
      walkedBytes += bytes
      walkedCount += 1
      if (kind === UNPROBED) {
        walkedUnprobed += 1
      } else {
        walkedWeight += weight
      }
      if (isHeavy) {
        heavyBytes += bytes
        heavyWeight += weight
      }
      continue
    }
    restBytes += bytes
    restWeight += weight
    restCount += 1
    if (kind === UNPROBED) {
      sampledUnprobed += 1
      sampledUnprobedWeight += weight
    }
    if (bytes > topBytes) {
      topBytes = bytes
      topWeight = weight
      topUnprobed = kind === UNPROBED
    }
  }
  // Why: a sample far denser than the others hid a giant from its weight; scaling its siblings
  // by it would multiply that giant across the collection.
  if (
    restCount > HIDDEN_GIANT_MIN_SAMPLES &&
    topBytes * (restWeight - topWeight) > HIDDEN_GIANT_RATIO * (restBytes - topBytes) * topWeight
  ) {
    restBytes -= topBytes
    restWeight -= topWeight
    walkedBytes += topBytes
    walkedCount += 1
    if (topUnprobed) {
      walkedUnprobed += 1
      sampledUnprobed -= 1
      sampledUnprobedWeight -= topWeight
    } else {
      walkedWeight += topWeight
    }
  }
  // Why flagged: with no object weighed, a lopsided collection is sized by its spread sample alone.
  if (probed === 0 && unprobed - walkedUnprobed - sampledUnprobed > 0) {
    budget.budgetHit = true
  }
  // Objects past the probe budget weigh the mean of those probed, keeping every weight in one unit.
  const unprobedMean =
    sampledUnprobed > 0
      ? sampledUnprobedWeight / sampledUnprobed
      : probed > 0
        ? probedWeight / probed
        : BYTES_OBJECT_BASE
  const poolWeight = knownWeight - walkedWeight + (unprobed - walkedUnprobed) * unprobedMean
  const bytesPerWeight =
    restWeight > 0 ? restBytes / restWeight : heavyWeight > 0 ? heavyBytes / heavyWeight : 1
  const restWindowBytes = leafTotal + bytesPerWeight * Math.max(0, poolWeight)
  // Why apart: the heaviest are outliers, so only the others stand for children past the window.
  let outlierLeafBytes = 0
  for (const bytes of heavyLeaves.weights) {
    outlierLeafBytes += bytes
  }
  const typicalCount = windowLength - walkedCount - heavyLeaves.weights.length
  const perTypicalChild =
    typicalCount > 0 ? Math.max(0, restWindowBytes - outlierLeafBytes) / typicalCount : 0
  const total = walkedBytes + restWindowBytes + perTypicalChild * (count - windowLength)
  return Number.isFinite(total) ? Math.round(total) : 0
}

/** A child that throws on inspection, or reports a nonsense size, weighs nothing. */
function weighInto(
  kinds: Uint8Array,
  weights: Float64Array,
  index: number,
  childAt: (index: number) => unknown,
  budget: SampleBudget
): void {
  let child: unknown
  try {
    child = childAt(index)
    const leaf = leafBytes(child)
    const known = leaf ?? collectionTableBytes(child)
    if (known !== null) {
      const sound = Number.isFinite(known) && known >= 0
      kinds[index] = leaf !== null || !sound ? LEAF : TABLE
      weights[index] = sound ? known : 0
      return
    }
  } catch {
    kinds[index] = LEAF
    return
  }
  if (budget.probesLeft <= 0) {
    kinds[index] = UNPROBED
    return
  }
  kinds[index] = PROBED
  weights[index] = probeObjectBytes(child, budget)
}

function estimateGuarded(estimateChild: (child: unknown) => number, child: unknown): number {
  // Why: one revoked proxy among a thousand rows must not drop the slice from the report.
  try {
    const bytes = estimateChild(child)
    return Number.isFinite(bytes) ? bytes : 0
  } catch {
    return 0
  }
}

function trackHeaviest(heaviest: Heaviest, index: number, weight: number): void {
  const { indexes, weights } = heaviest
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
