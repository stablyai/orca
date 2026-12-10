// Workspace-scoped structural sharing and full-recompute oracle for buildPatchedLeaves.

import { diffJsonValues } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { runtimeLeafKey } from '../records/runtime-leaf-record-projection'
import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'
import {
  failMainLayoutCacheOracle,
  isMainLayoutCacheOracleEnabled
} from '../surface/layout-cache-oracle-gate'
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

export function patchPartitionedUnordered(
  existing: WorkspacePartitionedMap<Mutable<RuntimeLeafRecord>>,
  actualRemovals: readonly string[],
  changedUpserts: readonly (readonly [string, RuntimeLeafRecord])[],
  ownLeaf: (key: string, input: RuntimeLeafRecord) => Mutable<RuntimeLeafRecord>
): WorkspacePartitionedMap<Mutable<RuntimeLeafRecord>> | null {
  const touchedBuckets = new Set<string>()
  const removalsByBucket = new Map<string, string[]>()
  for (const key of actualRemovals) {
    const bucketKey = existing.bucketKeyOf(key)
    if (bucketKey === undefined) {
      return null
    }
    touchedBuckets.add(bucketKey)
    const list = removalsByBucket.get(bucketKey)
    if (list) {
      list.push(key)
    } else {
      removalsByBucket.set(bucketKey, [key])
    }
  }
  const upsertsByBucket = new Map<string, [string, Mutable<RuntimeLeafRecord>][]>()
  for (const [key, input] of changedUpserts) {
    const existingBucket = existing.bucketKeyOf(key)
    if (existingBucket !== undefined) {
      const prev = existing.get(key)
      if (prev && prev.worktreeId !== input.worktreeId) {
        return null
      }
      touchedBuckets.add(existingBucket)
      const list = upsertsByBucket.get(existingBucket)
      const owned = ownLeaf(key, input)
      if (list) {
        list.push([key, owned])
      } else {
        upsertsByBucket.set(existingBucket, [[key, owned]])
      }
    } else {
      const targetBucket = input.worktreeId
      if (
        existing.bucketEntries(targetBucket) !== undefined &&
        !existing.hasSingleBucket(targetBucket)
      ) {
        return null
      }
      touchedBuckets.add(targetBucket)
      const list = upsertsByBucket.get(targetBucket)
      const owned = ownLeaf(key, input)
      if (list) {
        list.push([key, owned])
      } else {
        upsertsByBucket.set(targetBucket, [[key, owned]])
      }
    }
  }
  const replacements = new Map<string, ReadonlyMap<string, Mutable<RuntimeLeafRecord>>>()
  for (const bucketKey of touchedBuckets) {
    const nextBucket = new Map<string, Mutable<RuntimeLeafRecord>>(
      existing.bucketEntries(bucketKey)
    )
    for (const removedKey of removalsByBucket.get(bucketKey) ?? []) {
      nextBucket.delete(removedKey)
    }
    for (const [key, owned] of upsertsByBucket.get(bucketKey) ?? []) {
      nextBucket.set(key, owned)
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
