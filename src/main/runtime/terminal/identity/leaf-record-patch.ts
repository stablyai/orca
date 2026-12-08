import { runtimeLeafKey } from '../records/runtime-leaf-record-projection'
import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** True when every incoming leaf entry is already the exact owned record in `existing`. */
export function leavesMatchOwned(
  inputs: ReadonlyMap<string, RuntimeLeafRecord>,
  existing: ReadonlyMap<string, RuntimeLeafRecord>,
  ownedLeaves: WeakMap<RuntimeLeafRecord, RuntimeLeafRecord>
): boolean {
  if (inputs.size !== existing.size) {
    return false
  }
  for (const [key, input] of inputs) {
    const current = existing.get(key)
    if (!current || current !== input || ownedLeaves.get(input) !== current) {
      return false
    }
  }
  return true
}

/** Clones unowned incoming leaves and records pane candidates; returns null when every leaf is already owned unchanged. */
export function buildReplacedLeaves(
  inputs: ReadonlyMap<string, RuntimeLeafRecord>,
  existing: ReadonlyMap<string, Mutable<RuntimeLeafRecord>>,
  ownedLeaves: WeakMap<RuntimeLeafRecord, Mutable<RuntimeLeafRecord>>,
  trackKept: boolean,
  leafCandidates: { clear: () => void; set: (key: string, value: string) => void }
): { next: Map<string, Mutable<RuntimeLeafRecord>>; kept: number } | null {
  if (inputs === existing || leavesMatchOwned(inputs, existing, ownedLeaves)) {
    return null
  }
  const next = new Map<string, Mutable<RuntimeLeafRecord>>()
  leafCandidates.clear()
  let kept = 0
  for (const [key, input] of inputs) {
    if (trackKept && existing.has(key)) {
      kept += 1
    }
    const owned = ownedLeaves.get(input) ?? { ...input }
    ownedLeaves.set(owned, owned)
    next.set(key, owned)
    leafCandidates.set(key, owned.leafId)
  }
  return { next, kept }
}

/** Copy-on-write leaf patch: swaps the map so WeakMap indexes stay fresh and preserves canonical order on add/reorder. */
export function buildPatchedLeaves(
  existing: ReadonlyMap<string, Mutable<RuntimeLeafRecord>>,
  upserts: ReadonlyMap<string, RuntimeLeafRecord>,
  removedKeys: readonly string[],
  ownedLeaves: WeakMap<RuntimeLeafRecord, Mutable<RuntimeLeafRecord>>,
  leafCandidates: { set: (key: string, value: string) => void },
  canonicalLeaves?: readonly { tabId: string; leafId: string }[]
): Map<string, Mutable<RuntimeLeafRecord>> | null {
  let hasRemovals = false
  for (const key of removedKeys) {
    if (existing.has(key)) {
      hasRemovals = true
      break
    }
  }
  let hasUpserts = false
  for (const [key, input] of upserts) {
    const current = existing.get(key)
    if (!current || current !== input || ownedLeaves.get(input) !== current) {
      hasUpserts = true
      break
    }
  }
  if (!canonicalLeaves && !hasRemovals && !hasUpserts) {
    return null
  }
  const ownLeaf = (key: string, input: RuntimeLeafRecord): Mutable<RuntimeLeafRecord> => {
    const current = existing.get(key)
    if (current && current === input && ownedLeaves.get(input) === current) {
      return current
    }
    const owned = ownedLeaves.get(input) ?? { ...input }
    ownedLeaves.set(owned, owned)
    leafCandidates.set(key, owned.leafId)
    return owned
  }
  if (canonicalLeaves) {
    const next = new Map<string, Mutable<RuntimeLeafRecord>>()
    for (let i = 0; i < canonicalLeaves.length; i++) {
      const entry = canonicalLeaves[i]!
      const key = runtimeLeafKey(entry.tabId, entry.leafId)
      const input = upserts.get(key)
      if (input !== undefined) {
        next.set(key, ownLeaf(key, input))
      } else {
        const kept = existing.get(key)
        if (kept) {
          next.set(key, kept)
        }
      }
    }
    return next
  }
  const next = new Map(existing)
  for (const key of removedKeys) {
    next.delete(key)
  }
  for (const [key, input] of upserts) {
    next.set(key, ownLeaf(key, input))
  }
  return next
}
