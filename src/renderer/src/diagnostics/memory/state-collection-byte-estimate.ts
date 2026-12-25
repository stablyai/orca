/** Estimate sampled collection bytes alongside counts: OOM 97b9e86d grew ~700MB with only four new entries. Each slice is walked alone, so strings two slices share are reported by both, and records and Maps are sampled from their first entries; __budgetHitSlices marks scan saturation. */
import { holdsCensusBorrowedValues } from './census-borrowed-values'
import {
  BYTES_HASH_ENTRY,
  BYTES_OBJECT_BASE,
  BYTES_SLOT,
  collectionTableBytes,
  leafBytes
} from './heap-value-costs'
import {
  estimateChildrenBytes,
  SAMPLE_TARGET,
  sampleWindowCap,
  type SampleBudget
} from './weighted-child-byte-sample'

const NODE_BUDGET_PER_SLICE = 4096
const CHILD_BUDGET_PER_SLICE = 65536
const PROBE_KEY_BUDGET_PER_SLICE = 16384
const MAX_DEPTH = 12
// Rows of one shape share their key strings; a record wider than this is keyed by ids it alone holds.
const SHARED_SHAPE_MAX_KEYS = 64
const BYTES_PER_KILOBYTE = 1024

type EstimateContext = SampleBudget & {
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
        childrenLeft: CHILD_BUDGET_PER_SLICE,
        probesLeft: PROBE_KEY_BUDGET_PER_SLICE,
        budgetHit: false,
        seen
      }
      const bytes = estimateValueBytes(sliceValue, 0, ctx)
      if (!Number.isFinite(bytes) || bytes < 0) {
        continue
      }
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
  const leaf = leafBytes(value)
  if (leaf !== null) {
    return leaf
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: leafBytes returns null only for a non-null object.
  const node = value as object
  // Count cycles/shared references once per slice; retained-size analysis is outside this heuristic.
  if (ctx.seen.has(node)) {
    return 0
  }
  ctx.seen.add(node)
  if (ctx.nodesLeft <= 0 || depth >= MAX_DEPTH) {
    ctx.budgetHit = true
    return BYTES_OBJECT_BASE
  }
  ctx.nodesLeft -= 1
  const walkChild = (child: unknown): number => estimateValueBytes(child, depth + 1, ctx)
  const table = collectionTableBytes(node) ?? 0
  if (Array.isArray(node)) {
    return table + estimateChildrenBytes(node, node.length, node.length, true, walkChild, ctx)
  }
  if (node instanceof Map) {
    return (
      table +
      estimateKeyBytes(node.size, node.keys()) +
      estimateHashValues(node, node.values(), walkChild, ctx)
    )
  }
  if (node instanceof Set) {
    return table + estimateHashValues(node, node, walkChild, ctx)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guards above leave only a non-null, non-collection object here.
  const plainObject = node as Record<string, unknown>
  return BYTES_OBJECT_BASE + estimatePlainObjectEntries(plainObject, walkChild, ctx)
}

function estimateHashValues(
  collection: ReadonlyMap<unknown, unknown> | ReadonlySet<unknown>,
  values: Iterable<unknown>,
  walkChild: (child: unknown) => number,
  ctx: EstimateContext
): number {
  if (holdsCensusBorrowedValues(collection)) {
    return 0
  }
  const cap = sampleWindowCap(ctx)
  const head: unknown[] = []
  for (const value of values) {
    if (head.length >= cap) {
      break
    }
    head.push(value)
  }
  return estimateChildrenBytes(head, head.length, collection.size, false, walkChild, ctx)
}

/** Keys are short ids of one format, so the first few stand for the rest. */
function estimateKeyBytes(count: number, keys: Iterable<unknown>): number {
  let sampledBytes = 0
  let sampled = 0
  for (const key of keys) {
    if (sampled >= SAMPLE_TARGET) {
      break
    }
    sampledBytes += leafBytes(key) ?? BYTES_OBJECT_BASE
    sampled += 1
  }
  return sampled === 0 ? 0 : Math.round((sampledBytes / sampled) * count)
}

function estimatePlainObjectEntries(
  value: Record<string, unknown>,
  walkChild: (child: unknown) => number,
  ctx: EstimateContext
): number {
  const cap = sampleWindowCap(ctx)
  const headKeys: string[] = []
  const head: unknown[] = []
  let ownCount = 0
  // Why count past the cap: V8 has listed every key by the first iteration, so only reads cost more.
  for (const key in value) {
    if (!Object.hasOwn(value, key)) {
      continue
    }
    ownCount += 1
    if (head.length >= cap) {
      continue
    }
    if (headKeys.length < SAMPLE_TARGET) {
      headKeys.push(key)
    }
    // Why guarded: a throwing getter costs its own child, not the slice.
    try {
      head.push(value[key])
    } catch {
      head.push(undefined)
    }
  }
  return (
    estimateChildrenBytes(head, head.length, ownCount, false, walkChild, ctx) +
    (ownCount > SHARED_SHAPE_MAX_KEYS
      ? ownCount * BYTES_HASH_ENTRY + estimateKeyBytes(ownCount, headKeys)
      : ownCount * BYTES_SLOT)
  )
}
