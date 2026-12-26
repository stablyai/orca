import { copyFileSync, existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { PendingBrowserCookieImport } from '../../sessions/profiles/browser-session-meta-store'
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

function unlinkStagedCookieDb(stagedPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      unlinkSync(stagedPath + suffix)
    } catch {}
  }
}

function scopedPendingPath(entry: PendingBrowserCookieImport): string | null {
  return typeof entry !== 'string' && entry.format === SCOPED_COOKIE_IMPORT_FORMAT
    ? entry.path
    : null
}

function partitionCookiesPath(userDataPath: string, partition: string): string {
  const partitionName = partition.replace('persist:', '')
  const partitionDir = join(userDataPath, 'Partitions', partitionName)
  // Replay into the partition's existing modern or legacy DB location.
  return resolveChromiumCookiesPath(partitionDir) ?? join(partitionDir, 'Cookies')
}

function consumeStagedCookieImport(stagedPath: string): void {
  // Consume before updating metadata so a failed metadata write cannot replay stale cookies.
  const consumedPath = `${stagedPath}.consumed`
  renameFileWithWindowsRetry(stagedPath, consumedPath)
  for (const path of [consumedPath, `${stagedPath}-wal`, `${stagedPath}-shm`]) {
    try {
      unlinkSync(path)
    } catch {}
  }
}

export type StagedCookieReplay = {
  userDataPath: string
  knownPartitions: Set<string>
  pendingCookieImports: Record<string, PendingBrowserCookieImport>
}

// Worker only. Finish all SQLite writes before Chromium opens any partition.
export function replayStagedCookies({
  userDataPath,
  knownPartitions,
  pendingCookieImports
}: StagedCookieReplay): string[] {
  const completed: string[] = []
  for (const [partition, pendingEntry] of Object.entries(pendingCookieImports)) {
    if (!knownPartitions.has(partition)) {
      // Dropping metadata must not orphan a plaintext cookie DB, even for an unknown format.
      unlinkStagedCookieDb(typeof pendingEntry === 'string' ? pendingEntry : pendingEntry.path)
      completed.push(partition)
      continue
    }
    const scopedPath = scopedPendingPath(pendingEntry)
    const stagedPath = typeof pendingEntry === 'string' ? pendingEntry : scopedPath
    // Leave unknown formats pending for a newer build.
    if (!stagedPath) {
      continue
    }
    if (!existsSync(stagedPath)) {
      completed.push(partition)
      continue
    }

    const liveCookiesPath = partitionCookiesPath(userDataPath, partition)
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
        completed.push(partition)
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
      completed.push(partition)
    } catch (error) {
      // Retry transient failures for fourteen days without persisting another lifetime field.
      if (isPermanentStagedCookieImportFailure(error) || expired) {
        unlinkStagedCookieDb(stagedPath)
        completed.push(partition)
      }
    }
  }
  return completed
}
