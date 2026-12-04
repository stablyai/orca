/** Estimate sampled collection bytes alongside counts: OOM 97b9e86d grew ~700MB with only four new entries. Each slice is walked alone, so strings two slices share are reported by both; __budgetHitSlices marks scan saturation. */
import { holdsCensusBorrowedValues, type CensusCollection } from './census-borrowed-values'
import { BYTES_HASH_ENTRY, BYTES_OBJECT_BASE, BYTES_SLOT, shallowBytes } from './heap-value-costs'
import {
  estimateChildrenBytes,
  SAMPLE_TARGET,
  type ChildReader,
  type SampleBudget
} from './weighted-child-byte-sample'

const NODE_BUDGET_PER_SLICE = 4096
const ENTRY_SCAN_BUDGET_PER_SLICE = 4096
const ENTRY_DESCENT_RESERVE = 1024
const OBJECT_PROBE_BUDGET_PER_SLICE = 8192
const MAX_DEPTH = 12
// Rows of one shape share their key strings; a record wider than this is keyed by ids it alone holds.
const SHARED_SHAPE_MAX_KEYS = 64
const BYTES_PER_KILOBYTE = 1024

type EstimateContext = SampleBudget & {
  entriesLeft: number
  seen: WeakSet<object>
}

export function estimateStateCollectionKB(state: unknown, limit: number): Record<string, number> {
  if (typeof state !== 'object' || state === null) {
    return {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the typeof/null guard above guarantees state is a non-null object record.
  const stateRecord = state as Record<string, unknown>
  const topLevelObjects: [string, object][] = []
  for (const key in stateRecord) {
    if (!Object.hasOwn(stateRecord, key)) {
      continue
    }
    try {
      const value = stateRecord[key]
      if (typeof value === 'object' && value !== null) {
        topLevelObjects.push([key, value])
      }
    } catch {
      continue
    }
  }
  const sizes: [string, number][] = []
  let totalBytes = 0
  let successfulSlices = 0
  let budgetHitSlices = 0
  for (const key in stateRecord) {
    if (!Object.hasOwn(stateRecord, key)) {
      continue
    }
    let kb = 0
    // Throwing getters/revoked proxies must not sink the surviving census slices.
    try {
      const sliceValue = stateRecord[key]
      // Prevent slices holding a back-reference to the root store or to sibling top-level slices
      // (e.g. cached diff inputs) from double-counting other slices.
      const seen = new WeakSet<object>([state])
      if (typeof sliceValue === 'object' && sliceValue !== null) {
        for (const [otherKey, otherValue] of topLevelObjects) {
          if (otherKey !== key && otherValue !== sliceValue) {
            seen.add(otherValue)
          }
        }
      }
      const ctx: EstimateContext = {
        nodesLeft: NODE_BUDGET_PER_SLICE,
        entriesLeft: ENTRY_SCAN_BUDGET_PER_SLICE + ENTRY_DESCENT_RESERVE,
        probesLeft: OBJECT_PROBE_BUDGET_PER_SLICE,
        budgetHit: false,
        seen
      }
      const bytes = estimateValueBytes(sliceValue, 0, ctx)
      totalBytes += bytes
      successfulSlices += 1
      if (ctx.budgetHit) {
        budgetHitSlices += 1
      }
      kb = Math.round(bytes / BYTES_PER_KILOBYTE)
    } catch {
      continue
    }
    if (kb > 0) {
      sizes.push([key, kb])
    }
  }
  const totalKB = Math.round(totalBytes / BYTES_PER_KILOBYTE)
  if (sizes.length === 0) {
    const total: Record<string, number> = {}
    if (successfulSlices > 0) {
      total.__totalKB = totalKB
    }
    if (budgetHitSlices > 0) {
      total.__budgetHitSlices = budgetHitSlices
    }
    return total
  }
  sizes.sort((a, b) => b[1] - a[1])
  const top = Object.fromEntries(sizes.slice(0, limit))
  // Small unsaturated __totalKB can rule out the whole store and redirect investigation without local reproduction.
  top.__totalKB = totalKB
  if (budgetHitSlices > 0) {
    top.__budgetHitSlices = budgetHitSlices
  }
  return top
}

function estimateValueBytes(value: unknown, depth: number, ctx: EstimateContext): number {
  if (ctx.nodesLeft <= 0) {
    ctx.budgetHit = true
    return 0
  }
  ctx.nodesLeft -= 1
  const shallow = shallowBytes(value)
  if (typeof value !== 'object' || value === null) {
    return shallow ?? 0
  }
  // Count cycles/shared references once per slice; retained-size analysis is outside this heuristic.
  if (ctx.seen.has(value)) {
    return 0
  }
  ctx.seen.add(value)
  if (depth >= MAX_DEPTH) {
    ctx.budgetHit = true
    return BYTES_OBJECT_BASE
  }
  if (Array.isArray(value)) {
    return (shallow ?? 0) + estimateChildren(value.length, arrayReader(value), value, depth, ctx)
  }
  if (value instanceof Map) {
    return (
      (shallow ?? 0) +
      estimateKeyBytes(value.size, value.keys()) +
      estimateChildren(value.size, hashReader(value.values(), ctx), value, depth, ctx)
    )
  }
  if (value instanceof Set) {
    return (shallow ?? 0) + estimateChildren(value.size, hashReader(value, ctx), value, depth, ctx)
  }
  if (shallow !== null) {
    return shallow
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guards above leave only a non-null, non-collection object here.
  const plainObject = value as Record<string, unknown>
  return BYTES_OBJECT_BASE + estimatePlainObjectEntries(plainObject, depth, ctx)
}

function estimateChildren(
  count: number,
  readChildren: ChildReader,
  owner: CensusCollection,
  depth: number,
  ctx: EstimateContext
): number {
  if (holdsCensusBorrowedValues(owner)) {
    return 0
  }
  return estimateChildrenBytes(
    count,
    readChildren,
    (child) => estimateValueBytes(child, depth + 1, ctx),
    ctx
  )
}

function arrayReader(value: readonly unknown[]): ChildReader {
  return (visit) => {
    for (let index = 0; index < value.length; index += 1) {
      if (!visit(value[index])) {
        return
      }
    }
  }
}

function hashReader(values: Iterable<unknown>, ctx: EstimateContext): ChildReader {
  return (visit, weighing) => {
    for (const value of values) {
      // Why once: the second pass revisits only entries the first was charged for.
      if (weighing) {
        if (ctx.entriesLeft <= 0) {
          ctx.budgetHit = true
          return
        }
        ctx.entriesLeft -= 1
      }
      if (!visit(value)) {
        return
      }
    }
  }
}

/** Keys are short ids of one format, so the first few stand for the rest. */
function estimateKeyBytes(count: number, keys: Iterable<unknown>): number {
  let sampledBytes = 0
  let sampled = 0
  for (const key of keys) {
    if (sampled >= SAMPLE_TARGET) {
      break
    }
    sampledBytes += shallowBytes(key) ?? BYTES_OBJECT_BASE
    sampled += 1
  }
  return sampled === 0 ? 0 : Math.round((sampledBytes / sampled) * count)
}

function estimatePlainObjectEntries(
  value: Record<string, unknown>,
  depth: number,
  ctx: EstimateContext
): number {
  let ownCount = 0
  const sampledKeys: string[] = []
  const entryFloor = depth === 0 ? ENTRY_DESCENT_RESERVE : 0
  // Why: a leaking record must not turn a near-OOM breadcrumb into a full scan.
  for (const key in value) {
    if (ctx.entriesLeft <= entryFloor) {
      ctx.budgetHit = true
      break
    }
    ctx.entriesLeft -= 1
    if (Object.hasOwn(value, key)) {
      ownCount += 1
      if (sampledKeys.length < SAMPLE_TARGET) {
        sampledKeys.push(key)
      }
    }
  }
  const readOwnValues: ChildReader = (visit) => {
    let remaining = ownCount
    for (const key in value) {
      if (remaining <= 0) {
        return
      }
      if (Object.hasOwn(value, key)) {
        remaining -= 1
        if (!visit(value[key])) {
          return
        }
      }
    }
  }
  return (
    estimateChildren(ownCount, readOwnValues, value, depth, ctx) +
    (ownCount > SHARED_SHAPE_MAX_KEYS
      ? ownCount * BYTES_HASH_ENTRY + estimateKeyBytes(ownCount, sampledKeys)
      : ownCount * BYTES_SLOT)
  )
}
