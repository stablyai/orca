// Workspace-scoped structural sharing and full-recompute oracle for buildPatchedLeaves.

import { diffJsonValues } from '#shared/workspace-layout/layout-cache-oracle-diff'
import { runtimeLeafKey } from '../records/runtime-leaf-record-projection'
import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'
import {
  failMainLayoutCacheOracle,
  isMainLayoutCacheOracleEnabled
} from '../../../persistence/terminal-topology/layout-cache-oracle-gate'
import type { WorkspacePartitionedMap } from './workspace-partitioned-map'

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

export type CanonicalLeafEntry = { readonly tabId: string; readonly leafId: string }

export type WorkspaceLeafOrderScope = {
  readonly worktreeId: string
  readonly orderedKeys: readonly string[]
}

const MAX_LEAF_PATCH_ORACLE_SIZE = 512

export function buildPlainPatchedLeaves(
  existing: ReadonlyMap<string, Mutable<RuntimeLeafRecord>>,
  upserts: ReadonlyMap<string, RuntimeLeafRecord>,
  removedKeys: readonly string[],
  ownLeaf: (key: string, input: RuntimeLeafRecord) => Mutable<RuntimeLeafRecord>,
  canonicalLeaves?: readonly CanonicalLeafEntry[]
): Map<string, Mutable<RuntimeLeafRecord>> {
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

export function verifyPatchedLeavesOracle(
  actual: ReadonlyMap<string, Mutable<RuntimeLeafRecord>>,
  existing: ReadonlyMap<string, Mutable<RuntimeLeafRecord>>,
  upserts: ReadonlyMap<string, RuntimeLeafRecord>,
  removedKeys: readonly string[],
  ownedLeaves: WeakMap<RuntimeLeafRecord, Mutable<RuntimeLeafRecord>>,
  canonicalLeaves?: readonly CanonicalLeafEntry[]
): void {
  if (
    !(import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') ||
    !isMainLayoutCacheOracleEnabled() ||
    actual.size > MAX_LEAF_PATCH_ORACLE_SIZE
  ) {
    return
  }
  const resolveExpected = (key: string, input: RuntimeLeafRecord): Mutable<RuntimeLeafRecord> => {
    const current = existing.get(key)
    if (current && current === input && ownedLeaves.get(input) === current) {
      return current
    }
    return ownedLeaves.get(input) ?? { ...input }
  }
  const expected = buildPlainPatchedLeaves(
    existing,
    upserts,
    removedKeys,
    resolveExpected,
    canonicalLeaves
  )
  const diffs: string[] = []
  if (actual.size !== expected.size) {
    diffs.push(`size mismatch: actual=${actual.size} expected=${expected.size}`)
  }
  const actualEntries = [...actual.entries()]
  const expectedEntries = [...expected.entries()]
  const limit = Math.min(actualEntries.length, expectedEntries.length)
  for (let i = 0; i < limit && diffs.length < 8; i++) {
    const [ak, av] = actualEntries[i]!
    const [ek, ev] = expectedEntries[i]!
    if (ak !== ek) {
      diffs.push(`key[${i}]: actual=${JSON.stringify(ak)} expected=${JSON.stringify(ek)}`)
    } else if (av !== ev) {
      diffs.push(...diffJsonValues(`record[${JSON.stringify(ak)}]`, av, ev))
    }
  }
  if (diffs.length > 0) {
    failMainLayoutCacheOracle(
      'leaf-record-patch',
      `actual=${actual.size} expected=${expected.size}`,
      diffs
    )
  }
}

/** Rebuild only the touched workspace buckets; null when a key changes workspace or lands in a shared bucket. */
export function patchPartitionedUnordered<V extends { readonly worktreeId: string }>(
  existing: WorkspacePartitionedMap<V>,
  removals: readonly string[],
  upserts: readonly (readonly [string, V])[]
): WorkspacePartitionedMap<V> | null {
  const changesByBucket = new Map<
    string,
    { removals: string[]; upserts: (readonly [string, V])[] }
  >()
  const changesOf = (bucketKey: string) => {
    let changes = changesByBucket.get(bucketKey)
    if (!changes) {
      changes = { removals: [], upserts: [] }
      changesByBucket.set(bucketKey, changes)
    }
    return changes
  }
  for (const key of removals) {
    const bucketKey = existing.bucketKeyOf(key)
    if (bucketKey === undefined) {
      return null
    }
    changesOf(bucketKey).removals.push(key)
  }
  for (const upsert of upserts) {
    const [key, value] = upsert
    const existingBucket = existing.bucketKeyOf(key)
    if (existingBucket !== undefined) {
      const prev = existing.get(key)
      if (prev && prev.worktreeId !== value.worktreeId) {
        return null
      }
      changesOf(existingBucket).upserts.push(upsert)
    } else {
      const targetBucket = value.worktreeId
      if (
        existing.bucketEntries(targetBucket) !== undefined &&
        !existing.hasSingleBucket(targetBucket)
      ) {
        return null
      }
      changesOf(targetBucket).upserts.push(upsert)
    }
  }
  const replacements = new Map<string, ReadonlyMap<string, V>>()
  for (const [bucketKey, changes] of changesByBucket) {
    const nextBucket = new Map<string, V>(existing.bucketEntries(bucketKey))
    for (const key of changes.removals) {
      nextBucket.delete(key)
    }
    for (const [key, value] of changes.upserts) {
      nextBucket.set(key, value)
    }
    replacements.set(bucketKey, nextBucket)
  }
  return existing.patchBuckets(replacements)
}

export function patchPartitionedSingleWorkspace(
  existing: WorkspacePartitionedMap<Mutable<RuntimeLeafRecord>>,
  scope: WorkspaceLeafOrderScope,
  actualRemovals: readonly string[],
  upserts: ReadonlyMap<string, RuntimeLeafRecord>,
  changedUpserts: readonly (readonly [string, RuntimeLeafRecord])[],
  ownLeaf: (key: string, input: RuntimeLeafRecord) => Mutable<RuntimeLeafRecord>
): WorkspacePartitionedMap<Mutable<RuntimeLeafRecord>> | null {
  const scopedWs = scope.worktreeId
  for (const key of actualRemovals) {
    if (existing.bucketKeyOf(key) !== scopedWs) {
      return null
    }
  }
  const orderedKeySet = new Set(scope.orderedKeys)
  const prevScopedEntries = existing.bucketEntries(scopedWs)
  if (!prevScopedEntries) {
    return null
  }
  const removedSet = new Set(actualRemovals)
  for (const key of prevScopedEntries.keys()) {
    if (!removedSet.has(key) && !orderedKeySet.has(key)) {
      return null
    }
  }
  const otherBucketUpserts = new Map<string, [string, Mutable<RuntimeLeafRecord>][]>()
  for (const [key, input] of changedUpserts) {
    if (orderedKeySet.has(key)) {
      if (input.worktreeId !== scopedWs) {
        return null
      }
      continue
    }
    const existingBucket = existing.bucketKeyOf(key)
    if (existingBucket === undefined || existingBucket === scopedWs) {
      return null
    }
    const prev = existing.get(key)
    if (!prev || prev.worktreeId !== input.worktreeId) {
      return null
    }
    const owned = ownLeaf(key, input)
    const list = otherBucketUpserts.get(existingBucket)
    if (list) {
      list.push([key, owned])
    } else {
      otherBucketUpserts.set(existingBucket, [[key, owned]])
    }
  }
  const nextScopedBucket = new Map<string, Mutable<RuntimeLeafRecord>>()
  for (let i = 0; i < scope.orderedKeys.length; i++) {
    const key = scope.orderedKeys[i]!
    const input = upserts.get(key)
    if (input !== undefined) {
      if (input.worktreeId !== scopedWs) {
        return null
      }
      nextScopedBucket.set(key, ownLeaf(key, input))
    } else {
      const kept = existing.get(key)
      if (!kept || existing.bucketKeyOf(key) !== scopedWs) {
        return null
      }
      nextScopedBucket.set(key, kept)
    }
  }
  const replacements = new Map<string, ReadonlyMap<string, Mutable<RuntimeLeafRecord>>>([
    [scopedWs, nextScopedBucket]
  ])
  for (const [bucketKey, entries] of otherBucketUpserts) {
    const nextBucket = new Map(existing.bucketEntries(bucketKey))
    for (const [key, owned] of entries) {
      nextBucket.set(key, owned)
    }
    replacements.set(bucketKey, nextBucket)
  }
  return existing.patchBuckets(replacements)
}
