import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'
import { isMainLayoutCacheOracleEnabled } from '../../../persistence/terminal-topology/layout-cache-oracle-gate'
import {
  buildPlainPatchedLeaves,
  patchPartitionedSingleWorkspace,
  patchPartitionedUnordered,
  verifyPatchedLeavesOracle,
  type CanonicalLeafEntry,
  type WorkspaceLeafOrderScope
} from './leaf-record-patch-partitioned'
import { WorkspacePartitionedMap } from './workspace-partitioned-map'

export type { CanonicalLeafEntry, WorkspaceLeafOrderScope }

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
): { next: WorkspacePartitionedMap<Mutable<RuntimeLeafRecord>>; kept: number } | null {
  if (inputs === existing || leavesMatchOwned(inputs, existing, ownedLeaves)) {
    return null
  }
  leafCandidates.clear()
  let kept = 0

  const entries: [string, Mutable<RuntimeLeafRecord>][] = []
  for (const [key, input] of inputs) {
    if (trackKept && existing.has(key)) {
      kept += 1
    }
    const owned = ownedLeaves.get(input) ?? { ...input }
    ownedLeaves.set(owned, owned)
    entries.push([key, owned])
    leafCandidates.set(key, owned.leafId)
  }
  return {
    next: WorkspacePartitionedMap.fromEntries(entries, (_key, leaf) => leaf.worktreeId),
    kept
  }
}

/** Copy-on-write leaf patch: swaps map identity and copies only touched workspace buckets. */
export function buildPatchedLeaves(
  existing: WorkspacePartitionedMap<Mutable<RuntimeLeafRecord>>,
  upserts: ReadonlyMap<string, RuntimeLeafRecord>,
  removedKeys: readonly string[],
  ownedLeaves: WeakMap<RuntimeLeafRecord, Mutable<RuntimeLeafRecord>>,
  leafCandidates: { set: (key: string, value: string) => void },
  canonicalLeaves?: readonly CanonicalLeafEntry[] | (() => readonly CanonicalLeafEntry[]),
  workspaceScope?: WorkspaceLeafOrderScope
): WorkspacePartitionedMap<Mutable<RuntimeLeafRecord>> | null {
  const actualRemovals: string[] = []
  for (const key of removedKeys) {
    if (existing.has(key)) {
      actualRemovals.push(key)
    }
  }
  const changedUpserts: [string, RuntimeLeafRecord][] = []
  for (const [key, input] of upserts) {
    const current = existing.get(key)
    if (!current || current !== input || ownedLeaves.get(input) !== current) {
      changedUpserts.push([key, input])
    }
  }
  const hasOrderChange = canonicalLeaves !== undefined
  if (!hasOrderChange && actualRemovals.length === 0 && changedUpserts.length === 0) {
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
  const resolveCanonical = (): readonly CanonicalLeafEntry[] | undefined =>
    typeof canonicalLeaves === 'function' ? canonicalLeaves() : canonicalLeaves

  if (!hasOrderChange) {
    const next = patchPartitionedUnordered(
      existing,
      actualRemovals,
      changedUpserts.map(([key, input]) => [key, ownLeaf(key, input)] as const)
    )
    if (next) {
      if (
        (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
        isMainLayoutCacheOracleEnabled()
      ) {
        verifyPatchedLeavesOracle(next, existing, upserts, removedKeys, ownedLeaves, undefined)
      }
      return next
    }
  } else if (workspaceScope && existing.hasSingleBucket(workspaceScope.worktreeId)) {
    const next = patchPartitionedSingleWorkspace(
      existing,
      workspaceScope,
      actualRemovals,
      upserts,
      changedUpserts,
      ownLeaf
    )
    if (next) {
      if (
        (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
        isMainLayoutCacheOracleEnabled()
      ) {
        verifyPatchedLeavesOracle(
          next,
          existing,
          upserts,
          removedKeys,
          ownedLeaves,
          resolveCanonical()
        )
      }
      return next
    }
  }
  const rebuilt = buildPlainPatchedLeaves(
    existing,
    upserts,
    removedKeys,
    ownLeaf,
    resolveCanonical()
  )
  return WorkspacePartitionedMap.fromEntries(rebuilt, (_key, leaf) => leaf.worktreeId)
}

/** Delete one leaf from a partitioned leaf map. */
export function removeLeafFromRecords(
  records: WorkspacePartitionedMap<Mutable<RuntimeLeafRecord>>,
  key: string
): { next: WorkspacePartitionedMap<Mutable<RuntimeLeafRecord>>; removed: boolean } {
  const next = records.deleteKey(key)
  return next ? { next, removed: true } : { next: records, removed: false }
}

/** Clear all leaves from a partitioned leaf map. */
export function clearLeafRecordsMap(): WorkspacePartitionedMap<Mutable<RuntimeLeafRecord>> {
  return WorkspacePartitionedMap.empty<Mutable<RuntimeLeafRecord>>()
}
