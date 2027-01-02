import { app } from 'electron'
import { unlink } from 'node:fs/promises'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import {
  updatePendingCookieImports,
  readBrowserSessionSnapshot,
  type BrowserSessionSnapshot,
  type PendingBrowserCookieImport
} from '../../sessions/profiles/browser-session-meta-store'
import { isValidPersistedBrowserSessionProfile } from '../../sessions/profiles/browser-session-persisted-profile-validation'
import { replayStagedCookiesInWorker } from '../sources/source-sites/browser-cookie-source-sites-client'

type PendingCookieImportTarget = {
  metadataPath: string
  defaultPartition: string
}

function samePendingImport(a: PendingBrowserCookieImport, b: PendingBrowserCookieImport): boolean {
  return (
    a === b ||
    (typeof a === 'object' && typeof b === 'object' && a.format === b.format && a.path === b.path)
  )
}

/** A replacement import for the same partition belongs to a later launch. */
function persistCompletedBrowserCookieImports(
  path: string,
  defaultPartition: string,
  snapshot: BrowserSessionSnapshot,
  completed: string[]
): Promise<void> {
  return updatePendingCookieImports(path, defaultPartition, snapshot, (current) => {
    const pendingCookieImports = { ...current.pendingCookieImports }
    let changed = false
    for (const partition of completed) {
      if (
        Object.hasOwn(pendingCookieImports, partition) &&
        samePendingImport(
          pendingCookieImports[partition],
          snapshot.meta.pendingCookieImports[partition]
        )
      ) {
        delete pendingCookieImports[partition]
        changed = true
      }
    }
    if (!changed) {
      return null
    }
    const legacy = pendingCookieImports[defaultPartition]
    return { pendingCookieImports, pendingCookieDbPath: typeof legacy === 'string' ? legacy : null }
  })
}

export async function applyPendingBrowserCookieImports({
  metadataPath,
  defaultPartition,
  activeOrcaProfileId,
  snapshot,
  partitions
}: PendingCookieImportTarget & {
  activeOrcaProfileId: string
  snapshot: BrowserSessionSnapshot
  /** When set, replay only these partitions while preserving all other pending imports in metadata. */
  partitions?: ReadonlySet<string>
}): Promise<void> {
  const pendingCookieImports = partitions
    ? Object.fromEntries(
        Object.entries(snapshot.meta.pendingCookieImports).filter(([partition]) =>
          partitions.has(partition)
        )
      )
    : snapshot.meta.pendingCookieImports
  if (Object.keys(pendingCookieImports).length === 0) {
    return
  }
  // Partition-derived write paths must pass the same validation as the webview allowlist.
  const knownPartitions = new Set([defaultPartition])
  for (const profile of snapshot.meta.profiles) {
    if (isValidPersistedBrowserSessionProfile(profile, activeOrcaProfileId)) {
      knownPartitions.add(profile.partition)
    }
  }
  const completed = await replayStagedCookiesInWorker({
    userDataPath: app.getPath('userData'),
    knownPartitions,
    pendingCookieImports
  })
  await persistCompletedBrowserCookieImports(metadataPath, defaultPartition, snapshot, completed)
}

// Even a degraded import must prevent older staged cookies from overwriting it on restart.
export async function clearPendingBrowserCookieImport({
  metadataPath,
  defaultPartition,
  partition
}: PendingCookieImportTarget & { partition: string }): Promise<void> {
  const snapshot = await readBrowserSessionSnapshot(
    metadataPath,
    defaultPartition,
    'cookie-cleanup'
  )
  const pending = snapshot.meta.pendingCookieImports[partition]
  if (!pending) {
    return
  }
  const path = typeof pending === 'string' ? pending : pending.path
  // File consumption and metadata removal each provide a fallback against stale replay.
  const consumed = `${path}.consumed`
  const renamed = await renameFileWithWindowsRetryAsync(path, consumed).catch(() => false)
  await Promise.all(
    [renamed ? consumed : path, `${path}-wal`, `${path}-shm`].map((file) =>
      unlink(file).catch(() => {})
    )
  )
  await persistCompletedBrowserCookieImports(metadataPath, defaultPartition, snapshot, [partition])
}
