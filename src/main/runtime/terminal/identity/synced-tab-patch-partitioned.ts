// Workspace-scoped structural sharing and full-recompute oracle for patchSyncedTabs.

import type { RuntimeSyncedTab } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { diffJsonValues } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  failMainLayoutCacheOracle,
  isMainLayoutCacheOracleEnabled
} from '../surface/layout-cache-oracle-gate'
import type { WorkspacePartitionedMap } from './workspace-partitioned-map'

export type WorkspaceTabOrderScope = {
  readonly worktreeId: string
  readonly orderedTabIds: readonly string[]
}

const MAX_TAB_PATCH_ORACLE_SIZE = 512

export function buildPlainPatchedSyncedTabs(
  current: ReadonlyMap<string, Readonly<RuntimeSyncedTab>>,
  upsertTabs: readonly RuntimeSyncedTab[],
  removedTabIds: readonly string[],
  resolveTab: (tab: RuntimeSyncedTab) => Readonly<RuntimeSyncedTab>,
  canonicalTabs?: readonly RuntimeSyncedTab[]
): Map<string, Readonly<RuntimeSyncedTab>> | null {
  if (canonicalTabs) {
    const upsertById = new Map<string, RuntimeSyncedTab>()
    for (const tab of upsertTabs) {
      upsertById.set(tab.tabId, tab)
    }
    const next = new Map<string, Readonly<RuntimeSyncedTab>>()
    for (const tab of canonicalTabs) {
      const upsert = upsertById.get(tab.tabId)
      next.set(tab.tabId, upsert ? resolveTab(upsert) : (current.get(tab.tabId) ?? resolveTab(tab)))
    }
    return next
  }
  let changed = false
  for (const tabId of removedTabIds) {
    if (current.has(tabId)) {
      changed = true
      break
    }
  }
  const updated: [string, Readonly<RuntimeSyncedTab>][] = []
  for (const tab of upsertTabs) {
    const existing = current.get(tab.tabId)
    const resolved = resolveTab(tab)
    if (resolved !== existing) {
      updated.push([tab.tabId, resolved])
      changed = true
    }
  }
  if (!changed) {
    return null
  }
  const next = new Map(current)
  for (const tabId of removedTabIds) {
    next.delete(tabId)
  }
  for (const [tabId, resolved] of updated) {
    next.set(tabId, resolved)
  }
  return next
}

export function verifyPatchedTabsOracle(
  actual: ReadonlyMap<string, Readonly<RuntimeSyncedTab>>,
  previous: ReadonlyMap<string, Readonly<RuntimeSyncedTab>>,
  upsertTabs: readonly RuntimeSyncedTab[],
  removedTabIds: readonly string[],
  matches: (existing: Readonly<RuntimeSyncedTab>, incoming: RuntimeSyncedTab) => boolean,
  canonicalTabs?: readonly RuntimeSyncedTab[]
): void {
  if (
    !(import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') ||
    !isMainLayoutCacheOracleEnabled() ||
    actual.size > MAX_TAB_PATCH_ORACLE_SIZE
  ) {
    return
  }
  const resolveExpected = (tab: RuntimeSyncedTab): Readonly<RuntimeSyncedTab> => {
    const existing = previous.get(tab.tabId)
    return existing && matches(existing, tab) ? existing : structuredClone(tab)
  }
  const expected = buildPlainPatchedSyncedTabs(
    previous,
    upsertTabs,
    removedTabIds,
    resolveExpected,
    canonicalTabs
  )
  if (!expected) {
    return
  }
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
      diffs.push(...diffJsonValues(`tab[${JSON.stringify(ak)}]`, av, ev))
    }
  }
  if (diffs.length > 0) {
    failMainLayoutCacheOracle(
      'synced-tab-patch',
      `actual=${actual.size} expected=${expected.size}`,
      diffs
    )
  }
}

export function patchPartitionedTabsUnordered(
  current: WorkspacePartitionedMap<Readonly<RuntimeSyncedTab>>,
  upsertTabs: readonly RuntimeSyncedTab[],
  removedTabIds: readonly string[],
  resolveTab: (tab: RuntimeSyncedTab) => Readonly<RuntimeSyncedTab>
): WorkspacePartitionedMap<Readonly<RuntimeSyncedTab>> | 'unchanged' | null {
  const actualRemovals: string[] = []
  for (const tabId of removedTabIds) {
    if (current.has(tabId)) {
      actualRemovals.push(tabId)
    }
  }
  const updated: [string, Readonly<RuntimeSyncedTab>][] = []
  for (const tab of upsertTabs) {
    const existing = current.get(tab.tabId)
    const resolved = resolveTab(tab)
    if (resolved !== existing) {
      updated.push([tab.tabId, resolved])
    }
  }
  if (actualRemovals.length === 0 && updated.length === 0) {
    return 'unchanged'
  }
  const touchedBuckets = new Set<string>()
  const removalsByBucket = new Map<string, string[]>()
  for (const tabId of actualRemovals) {
    const bucketKey = current.bucketKeyOf(tabId)
    if (bucketKey === undefined) {
      return null
    }
    touchedBuckets.add(bucketKey)
    const list = removalsByBucket.get(bucketKey)
    if (list) {
      list.push(tabId)
    } else {
      removalsByBucket.set(bucketKey, [tabId])
    }
  }
  const upsertsByBucket = new Map<string, [string, Readonly<RuntimeSyncedTab>][]>()
  for (const [tabId, resolved] of updated) {
    const existingBucket = current.bucketKeyOf(tabId)
    if (existingBucket !== undefined) {
      const prev = current.get(tabId)
      if (prev && prev.worktreeId !== resolved.worktreeId) {
        return null
      }
      touchedBuckets.add(existingBucket)
      const list = upsertsByBucket.get(existingBucket)
      if (list) {
        list.push([tabId, resolved])
      } else {
        upsertsByBucket.set(existingBucket, [[tabId, resolved]])
      }
    } else {
      const targetBucket = resolved.worktreeId
      if (
        current.bucketEntries(targetBucket) !== undefined &&
        !current.hasSingleBucket(targetBucket)
      ) {
        return null
      }
      touchedBuckets.add(targetBucket)
      const list = upsertsByBucket.get(targetBucket)
      if (list) {
        list.push([tabId, resolved])
      } else {
        upsertsByBucket.set(targetBucket, [[tabId, resolved]])
      }
    }
  }
  const replacements = new Map<string, ReadonlyMap<string, Readonly<RuntimeSyncedTab>>>()
  for (const bucketKey of touchedBuckets) {
    const nextBucket = new Map<string, Readonly<RuntimeSyncedTab>>(current.bucketEntries(bucketKey))
    for (const tabId of removalsByBucket.get(bucketKey) ?? []) {
      nextBucket.delete(tabId)
    }
    for (const [tabId, resolved] of upsertsByBucket.get(bucketKey) ?? []) {
      nextBucket.set(tabId, resolved)
    }
    replacements.set(bucketKey, nextBucket)
  }
  return current.patchBuckets(replacements)
}

export function patchPartitionedTabsSingleWorkspace(
  current: WorkspacePartitionedMap<Readonly<RuntimeSyncedTab>>,
  scope: WorkspaceTabOrderScope,
  upsertTabs: readonly RuntimeSyncedTab[],
  removedTabIds: readonly string[],
  resolveTab: (tab: RuntimeSyncedTab) => Readonly<RuntimeSyncedTab>
): WorkspacePartitionedMap<Readonly<RuntimeSyncedTab>> | null {
  const scopedWs = scope.worktreeId
  for (const tabId of removedTabIds) {
    if (current.has(tabId) && current.bucketKeyOf(tabId) !== scopedWs) {
      return null
    }
  }
  const prevEntries = current.bucketEntries(scopedWs)
  if (!prevEntries) {
    return null
  }
  const orderedSet = new Set(scope.orderedTabIds)
  const removedSet = new Set(removedTabIds)
  for (const tabId of prevEntries.keys()) {
    if (!removedSet.has(tabId) && !orderedSet.has(tabId)) {
      return null
    }
  }
  const upsertById = new Map<string, RuntimeSyncedTab>()
  for (const tab of upsertTabs) {
    if (tab.worktreeId !== scopedWs || !orderedSet.has(tab.tabId)) {
      return null
    }
    upsertById.set(tab.tabId, tab)
  }
  const nextBucket = new Map<string, Readonly<RuntimeSyncedTab>>()
  for (let i = 0; i < scope.orderedTabIds.length; i++) {
    const tabId = scope.orderedTabIds[i]!
    const upsert = upsertById.get(tabId)
    if (upsert) {
      nextBucket.set(tabId, resolveTab(upsert))
    } else {
      const kept = current.get(tabId)
      if (!kept || current.bucketKeyOf(tabId) !== scopedWs) {
        return null
      }
      nextBucket.set(tabId, kept)
    }
  }
  return current.patchBuckets(new Map([[scopedWs, nextBucket]]))
}
