import { readdir } from 'node:fs/promises'
import {
  normalizePreparationAdminEntryKey,
  normalizePreparationAdminPathKey,
  type PreparationAdminEventLeaf
} from './worktree-preparation-admin-path'

export type PreparationAdminState = 'creating' | 'ready' | 'refreshing' | 'discarding' | 'discarded'

export type TrackedPreparationAdminRecord = {
  commonDirKey: string
  entryKey: string
  state: PreparationAdminState
  token: number
  lockPathKey?: string
  createdFinishedAt: number | null
  settledAt: number | null
  discardedAt: number | null
}

export const PREPARATION_ADMIN_TRAILING_EVENT_GRACE_MS = 5_000
export const PREPARATION_ADMIN_DISCARD_RETENTION_MS = 6 * 60_000
const MAX_DISCARDED_TOMBSTONES = 64

export const entriesByCommonDir = new Map<string, Map<string, TrackedPreparationAdminRecord>>()
export const recordsByLockPath = new Map<string, TrackedPreparationAdminRecord>()
const discardedOrder: TrackedPreparationAdminRecord[] = []
let nextToken = 0

export function nextPreparationAdminToken(): number {
  return ++nextToken
}

export function detachLockPathBinding(record: TrackedPreparationAdminRecord): void {
  if (record.lockPathKey && recordsByLockPath.get(record.lockPathKey) === record) {
    recordsByLockPath.delete(record.lockPathKey)
  }
  record.lockPathKey = undefined
}

function removeFromDiscardedOrder(record: TrackedPreparationAdminRecord): void {
  const index = discardedOrder.indexOf(record)
  if (index !== -1) {
    discardedOrder.splice(index, 1)
  }
}

export function deletePreparationAdminRecord(record: TrackedPreparationAdminRecord): void {
  detachLockPathBinding(record)
  removeFromDiscardedOrder(record)
  const repoMap = entriesByCommonDir.get(record.commonDirKey)
  if (repoMap?.get(record.entryKey) === record) {
    repoMap.delete(record.entryKey)
    if (repoMap.size === 0) {
      entriesByCommonDir.delete(record.commonDirKey)
    }
  }
}

export function storePreparationAdminRecord(record: TrackedPreparationAdminRecord): void {
  let repoMap = entriesByCommonDir.get(record.commonDirKey)
  if (!repoMap) {
    repoMap = new Map()
    entriesByCommonDir.set(record.commonDirKey, repoMap)
  }
  const previous = repoMap.get(record.entryKey)
  if (previous && previous !== record) {
    detachLockPathBinding(previous)
    removeFromDiscardedOrder(previous)
  }
  repoMap.set(record.entryKey, record)
}

export function bindPreparationAdminLockPath(
  record: TrackedPreparationAdminRecord,
  lockPath: string
): void {
  detachLockPathBinding(record)
  const key = normalizePreparationAdminPathKey(lockPath)
  record.lockPathKey = key
  recordsByLockPath.set(key, record)
}

export function getPreparationAdminRecord(
  commonDirKey: string,
  entryKey: string
): TrackedPreparationAdminRecord | undefined {
  return entriesByCommonDir.get(commonDirKey)?.get(entryKey)
}

export function transitionPreparationAdminToDiscarded(
  record: TrackedPreparationAdminRecord,
  now: number,
  createdFinishedAt?: number | null
): void {
  detachLockPathBinding(record)
  removeFromDiscardedOrder(record)
  record.state = 'discarded'
  if (createdFinishedAt !== undefined) {
    record.createdFinishedAt = createdFinishedAt
  }
  record.discardedAt = now
  discardedOrder.push(record)
  while (discardedOrder.length > 0) {
    const oldest = discardedOrder[0]
    const expired =
      oldest.state !== 'discarded' ||
      oldest.discardedAt === null ||
      now - oldest.discardedAt > PREPARATION_ADMIN_DISCARD_RETENTION_MS
    if (!expired && discardedOrder.length <= MAX_DISCARDED_TOMBSTONES) {
      break
    }
    discardedOrder.shift()
    if (oldest.state === 'discarded') {
      deletePreparationAdminRecord(oldest)
    }
  }
}

export async function hasOnlyTrackedPreparationAdminEntries(
  commonDirPath: string,
  worktreesDir: string
): Promise<boolean> {
  if (entriesByCommonDir.size === 0) {
    return false
  }
  const repoMap = entriesByCommonDir.get(normalizePreparationAdminPathKey(commonDirPath))
  if (!repoMap || repoMap.size === 0) {
    return false
  }
  try {
    const entries = await readdir(worktreesDir, { withFileTypes: true })
    if (entries.some((entry) => entry.isSymbolicLink())) {
      return false
    }
    const dirs = entries.filter((entry) => entry.isDirectory())
    return (
      dirs.length > 0 &&
      dirs.every((entry) => {
        const record = repoMap.get(normalizePreparationAdminEntryKey(entry.name))
        return Boolean(record && record.state !== 'discarded')
      })
    )
  } catch {
    return false
  }
}

export function shouldSuppressPreparationAdminEvent(
  commonDirPath: string,
  entryName: string,
  eventType: 'create' | 'update' | 'delete',
  leafPath: PreparationAdminEventLeaf,
  now = Date.now()
): boolean {
  if (entriesByCommonDir.size === 0) {
    return false
  }
  const record = getPreparationAdminRecord(
    normalizePreparationAdminPathKey(commonDirPath),
    normalizePreparationAdminEntryKey(entryName)
  )
  if (!record) {
    return false
  }
  if (record.state === 'creating' || record.state === 'discarding') {
    return true
  }
  if (record.state === 'ready' || record.state === 'refreshing') {
    if (eventType === 'delete') {
      if (leafPath === 'locked' || leafPath === null) {
        deletePreparationAdminRecord(record)
      }
      return false
    }
    if (
      leafPath === 'HEAD' ||
      leafPath === 'index' ||
      leafPath === 'logs/HEAD' ||
      eventType === 'create' ||
      leafPath === null
    ) {
      return true
    }
    const withinCreateGrace =
      record.createdFinishedAt !== null &&
      now - record.createdFinishedAt <= PREPARATION_ADMIN_TRAILING_EVENT_GRACE_MS
    if (!withinCreateGrace && (leafPath === 'gitdir' || leafPath === 'locked')) {
      deletePreparationAdminRecord(record)
    }
    return withinCreateGrace
  }
  if (
    record.discardedAt === null ||
    now - record.discardedAt > PREPARATION_ADMIN_DISCARD_RETENTION_MS
  ) {
    deletePreparationAdminRecord(record)
    return false
  }
  if (eventType === 'delete') {
    return true
  }
  if (eventType === 'update') {
    return now - record.discardedAt <= PREPARATION_ADMIN_TRAILING_EVENT_GRACE_MS
  }
  if (
    record.createdFinishedAt !== null &&
    now - record.createdFinishedAt <= PREPARATION_ADMIN_TRAILING_EVENT_GRACE_MS
  ) {
    return true
  }
  deletePreparationAdminRecord(record)
  return false
}

export function _resetPreparationAdminRegistryForTests(): void {
  entriesByCommonDir.clear()
  recordsByLockPath.clear()
  discardedOrder.length = 0
  nextToken = 0
}
