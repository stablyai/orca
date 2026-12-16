import { app } from 'electron'
import { copyFileSync, existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import {
  loadBrowserSessionMeta,
  persistBrowserSessionMeta,
  type PendingBrowserCookieImport
} from '../../sessions/profiles/browser-session-meta-store'
import { isValidPersistedBrowserSessionProfile } from '../../sessions/profiles/browser-session-persisted-profile-validation'
import {
  applyScopedStagedCookieImport,
  isScopedStagedCookieImport,
  isPermanentStagedCookieImportFailure,
  InvalidStagedCookieImportError,
  removeCookieImportScopeMarker,
  SCOPED_COOKIE_IMPORT_FORMAT
} from './browser-cookie-staged-import'
import { resolveChromiumCookiesPath } from '../chromium/chromium-cookie-path'

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

function unlinkStagedCookieDb(stagedPath: string): void {
  let failure: unknown
  for (const suffix of ['', '.consumed', '-wal', '-shm']) {
    try {
      unlinkSync(stagedPath + suffix)
    } catch (error) {
      if (!isMissingFileError(error)) {
        failure ??= error
      }
    }
  }
  if (failure) {
    throw failure
  }
}

type PendingCookieImportTarget = {
  // Resolve inside the caller's error boundary.
  resolveMetadataPath: () => string
  defaultPartition: string
}

function legacyPendingPath(entry: PendingBrowserCookieImport | undefined): string | null {
  return typeof entry === 'string' ? entry : null
}

function scopedPendingPath(entry: PendingBrowserCookieImport): string | null {
  return typeof entry !== 'string' && entry.format === SCOPED_COOKIE_IMPORT_FORMAT
    ? entry.path
    : null
}

function partitionCookiesPath(partition: string) {
  const partitionName = partition.replace('persist:', '')
  const partitionDir = join(app.getPath('userData'), 'Partitions', partitionName)
  // Replay into the partition's existing modern or legacy DB location.
  const existing = resolveChromiumCookiesPath(partitionDir)
  return {
    liveCookiesPath: existing ?? join(partitionDir, 'Cookies'),
    liveCookiesExist: existing !== null
  }
}

const CONSUMED_FORMAT = 'consumed'

function openPendingImports({ resolveMetadataPath, defaultPartition }: PendingCookieImportTarget) {
  const { profiles, pendingCookieImports } = loadBrowserSessionMeta(
    resolveMetadataPath,
    defaultPartition,
    {
      strict: true
    }
  )
  const persist = (): void =>
    persistBrowserSessionMeta(
      resolveMetadataPath,
      defaultPartition,
      {
        pendingCookieImports,
        pendingCookieDbPath: legacyPendingPath(pendingCookieImports[defaultPartition])
      },
      { strict: true }
    )
  const invalidate = (partition: string, path: string): void => {
    // Keep the path for cleanup, but durably disable replay before touching the live jar.
    pendingCookieImports[partition] = { format: CONSUMED_FORMAT, path }
    persist()
  }
  const remove = (partition: string, path: string, deferBusyCleanup = false): void => {
    try {
      unlinkStagedCookieDb(path)
    } catch (error) {
      if (
        deferBusyCleanup &&
        error instanceof Error &&
        'code' in error &&
        (error.code === 'EBUSY' ||
          (process.platform === 'win32' && (error.code === 'EPERM' || error.code === 'EACCES')))
      ) {
        return
      }
      throw error
    }
    delete pendingCookieImports[partition]
  }
  return { profiles, pendingCookieImports, invalidate, remove, persist }
}

// Replay before session.fromPartition opens CookieMonster's in-memory DB.
export function applyPendingBrowserCookieImports({
  resolveMetadataPath,
  defaultPartition,
  activeOrcaProfileId
}: PendingCookieImportTarget & { activeOrcaProfileId: string }): void {
  try {
    const { profiles, pendingCookieImports, invalidate, remove, persist } = openPendingImports({
      resolveMetadataPath,
      defaultPartition
    })
    const pendingEntries = Object.entries(pendingCookieImports)
    if (pendingEntries.length === 0) {
      return
    }
    // Partition-derived write paths must pass the same validation as the webview allowlist.
    const knownPartitions = new Set([defaultPartition])
    for (const profile of profiles) {
      if (isValidPersistedBrowserSessionProfile(profile, activeOrcaProfileId)) {
        knownPartitions.add(profile.partition)
      }
    }
    const discardEntry = (partition: string, path: string): void => {
      try {
        remove(partition, path)
      } catch {}
    }

    for (const [partition, pendingEntry] of pendingEntries) {
      if (
        !knownPartitions.has(partition) ||
        (typeof pendingEntry !== 'string' && pendingEntry.format === CONSUMED_FORMAT)
      ) {
        // Dropping metadata must not orphan a plaintext cookie DB or sidecar; retain until all four files are absent.
        discardEntry(partition, typeof pendingEntry === 'string' ? pendingEntry : pendingEntry.path)
        continue
      }
      const scopedPath = scopedPendingPath(pendingEntry)
      const stagedPath = typeof pendingEntry === 'string' ? pendingEntry : scopedPath
      // Leave unknown formats pending for a newer build.
      if (!stagedPath) {
        continue
      }
      let modifiedAt: number
      try {
        modifiedAt = statSync(stagedPath).mtimeMs
      } catch (error) {
        if (isMissingFileError(error)) {
          discardEntry(partition, stagedPath)
        }
        continue
      }

      const { liveCookiesPath, liveCookiesExist } = partitionCookiesPath(partition)
      let applied = false
      const expired = Date.now() - modifiedAt >= 14 * 24 * 60 * 60 * 1_000
      try {
        mkdirSync(join(liveCookiesPath, '..'), { recursive: true })
        // A scoped stage is a complete image; copy it if no live DB exists to merge into.
        const markedScopedImage = isScopedStagedCookieImport(stagedPath)
        if (!markedScopedImage) {
          if (scopedPath) {
            throw new InvalidStagedCookieImportError(
              'Scoped cookie import is missing its scope marker'
            )
          }
          // Never replace the live jar with an unmarked legacy whole-image stage.
          if (!expired) {
            continue
          }
          discardEntry(partition, stagedPath)
          continue
        }
        if (liveCookiesExist) {
          invalidate(partition, stagedPath)
          applied = applyScopedStagedCookieImport(liveCookiesPath, stagedPath)
        } else {
          // Prepare the WAL before consuming the stage. SQLite rebuilds the shared-memory index.
          for (const suffix of ['-wal', '-shm']) {
            try {
              unlinkSync(liveCookiesPath + suffix)
            } catch (error) {
              if (!isMissingFileError(error)) {
                throw error
              }
            }
          }
          const stagedWal = `${stagedPath}-wal`
          const liveWal = `${liveCookiesPath}-wal`
          if (existsSync(stagedWal)) {
            try {
              copyFileSync(stagedWal, liveWal)
            } catch {
              continue
            }
          }
          try {
            invalidate(partition, stagedPath)
            copyFileSync(stagedPath, liveCookiesPath)
          } catch (error) {
            try {
              unlinkSync(liveWal)
            } catch {}
            throw error
          }
          applied = true
          removeCookieImportScopeMarker(liveCookiesPath)
        }
        discardEntry(partition, stagedPath)
      } catch (error) {
        if (applied || isPermanentStagedCookieImportFailure(error) || expired) {
          discardEntry(partition, stagedPath)
        } else {
          // Retry transient failures only while the live jar is untouched.
          pendingCookieImports[partition] = pendingEntry
        }
      }
    }
    persist()
  } catch {}
}

// Even a degraded import must prevent older staged cookies from overwriting it on restart.
export function clearPendingBrowserCookieImport({
  resolveMetadataPath,
  defaultPartition,
  partition,
  requireCleanup
}: PendingCookieImportTarget & { partition: string; requireCleanup?: boolean }): void {
  const { pendingCookieImports, invalidate, remove, persist } = openPendingImports({
    resolveMetadataPath,
    defaultPartition
  })
  const pendingEntry = pendingCookieImports[partition]
  if (!pendingEntry) {
    return
  }
  const stagedPath = typeof pendingEntry === 'string' ? pendingEntry : pendingEntry.path
  try {
    invalidate(partition, stagedPath)
  } finally {
    // A metadata lock must not prevent us from deleting a superseded stage.
    remove(partition, stagedPath, !requireCleanup)
  }
  // A busy file keeps its durable consumed entry for cleanup on the next launch.
  if (!pendingCookieImports[partition]) {
    persist()
  }
}
