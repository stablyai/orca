import { app } from 'electron'
import { copyFileSync, existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import {
  loadBrowserSessionMeta,
  persistBrowserSessionMeta,
  type PendingBrowserCookieImport
} from '../../sessions/profiles/browser-session-meta-store'
import { isValidPersistedBrowserSessionProfile } from '../../sessions/profiles/browser-session-persisted-profile-validation'
import { renameFileWithWindowsRetry } from '../../../../shared/file-write/windows-retry-file-operations'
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

function unlinkStagedCookieDb(stagedPath: string, throwOnError = false): void {
  for (const suffix of ['', '.consumed', '-wal', '-shm']) {
    try {
      unlinkSync(stagedPath + suffix)
    } catch (error) {
      if (throwOnError && !isMissingFileError(error)) {
        throw error
      }
    }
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

function partitionCookiesPath(partition: string): string {
  const partitionName = partition.replace('persist:', '')
  const partitionDir = join(app.getPath('userData'), 'Partitions', partitionName)
  // Replay into the partition's existing modern or legacy DB location.
  return resolveChromiumCookiesPath(partitionDir) ?? join(partitionDir, 'Cookies')
}

function consumeStagedCookieImport(stagedPath: string, throwOnError = false): void {
  // Consume before updating metadata so a failed metadata write cannot replay stale cookies.
  const consumedPath = `${stagedPath}.consumed`
  renameFileWithWindowsRetry(stagedPath, consumedPath)
  for (const path of [consumedPath, `${stagedPath}-wal`, `${stagedPath}-shm`]) {
    try {
      unlinkSync(path)
    } catch (error) {
      if (throwOnError && !isMissingFileError(error)) {
        throw error
      }
    }
  }
}

// Replay before session.fromPartition opens CookieMonster's in-memory DB.
export function applyPendingBrowserCookieImports({
  resolveMetadataPath,
  defaultPartition,
  activeOrcaProfileId
}: PendingCookieImportTarget & { activeOrcaProfileId: string }): void {
  try {
    const meta = loadBrowserSessionMeta(resolveMetadataPath, defaultPartition)
    const pendingEntries = Object.entries(meta.pendingCookieImports)
    if (pendingEntries.length === 0) {
      return
    }
    // Partition-derived write paths must pass the same validation as the webview allowlist.
    const knownPartitions = new Set([defaultPartition])
    for (const profile of meta.profiles) {
      if (isValidPersistedBrowserSessionProfile(profile, activeOrcaProfileId)) {
        knownPartitions.add(profile.partition)
      }
    }
    const remainingEntries = { ...meta.pendingCookieImports }

    for (const [partition, pendingEntry] of pendingEntries) {
      if (!knownPartitions.has(partition)) {
        // Dropping metadata must not orphan a plaintext cookie DB, even for an unknown format.
        unlinkStagedCookieDb(typeof pendingEntry === 'string' ? pendingEntry : pendingEntry.path)
        delete remainingEntries[partition]
        continue
      }
      const scopedPath = scopedPendingPath(pendingEntry)
      const stagedPath = typeof pendingEntry === 'string' ? pendingEntry : scopedPath
      // Leave unknown formats pending for a newer build.
      if (!stagedPath) {
        continue
      }
      if (!existsSync(stagedPath)) {
        delete remainingEntries[partition]
        continue
      }

      const liveCookiesPath = partitionCookiesPath(partition)
      let expired = false
      try {
        expired = Date.now() - statSync(stagedPath).mtimeMs >= 14 * 24 * 60 * 60 * 1_000
        mkdirSync(join(liveCookiesPath, '..'), { recursive: true })
        // A scoped stage is a complete image; copy it if no live DB exists to merge into.
        const liveCookiesExist = existsSync(liveCookiesPath)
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
          unlinkStagedCookieDb(stagedPath)
          delete remainingEntries[partition]
          continue
        }
        const copiedScopedImage = !liveCookiesExist && markedScopedImage
        const appliedScopedImport =
          liveCookiesExist && markedScopedImage
            ? applyScopedStagedCookieImport(liveCookiesPath, stagedPath)
            : false
        if (!appliedScopedImport) {
          // Only a validated scoped image may initialize an absent live database.
          copyFileSync(stagedPath, liveCookiesPath)
          // Stale WAL/SHM sidecars would corrupt the replaced cookie DB.
          let sidecarCopyFailed = false
          for (const suffix of ['-wal', '-shm']) {
            try {
              unlinkSync(liveCookiesPath + suffix)
            } catch {}
            const stagingSidecar = stagedPath + suffix
            if (!existsSync(stagingSidecar)) {
              continue
            }
            try {
              copyFileSync(stagingSidecar, liveCookiesPath + suffix)
            } catch {
              sidecarCopyFailed = true
            }
          }
          if (sidecarCopyFailed) {
            throw new Error('Could not copy scoped cookie import sidecars')
          }
          if (copiedScopedImage) {
            removeCookieImportScopeMarker(liveCookiesPath)
          }
        }
        consumeStagedCookieImport(stagedPath)
        delete remainingEntries[partition]
      } catch (error) {
        // Retry transient failures for fourteen days without persisting another lifetime field.
        if (isPermanentStagedCookieImportFailure(error) || expired) {
          unlinkStagedCookieDb(stagedPath)
          delete remainingEntries[partition]
        }
      }
    }
    persistBrowserSessionMeta(resolveMetadataPath, defaultPartition, {
      pendingCookieImports: remainingEntries,
      pendingCookieDbPath: legacyPendingPath(remainingEntries[defaultPartition])
    })
  } catch {}
}

// Even a degraded import must prevent older staged cookies from overwriting it on restart.
export function clearPendingBrowserCookieImport({
  resolveMetadataPath,
  defaultPartition,
  partition
}: PendingCookieImportTarget & { partition: string }): void {
  const meta = loadBrowserSessionMeta(resolveMetadataPath, defaultPartition)
  if (!(partition in meta.pendingCookieImports)) {
    return
  }
  const pendingCookieImports = { ...meta.pendingCookieImports }
  const pendingEntry = pendingCookieImports[partition]
  const stagedPath = typeof pendingEntry === 'string' ? pendingEntry : pendingEntry.path
  // Remove staged DB and sidecars before discarding metadata so cleanup failure never orphans credentials.
  if (existsSync(stagedPath)) {
    consumeStagedCookieImport(stagedPath, true)
  } else {
    unlinkStagedCookieDb(stagedPath, true)
  }
  delete pendingCookieImports[partition]
  persistBrowserSessionMeta(resolveMetadataPath, defaultPartition, {
    pendingCookieImports,
    pendingCookieDbPath: legacyPendingPath(pendingCookieImports[defaultPartition])
  })
}
