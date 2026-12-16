import { randomUUID } from 'node:crypto'
import { syncDirectoryDurablySync } from '../../../filesystem/durable-file-write'
import { app } from 'electron'
import { linkSync, mkdirSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  loadBrowserSessionMeta,
  persistBrowserSessionMeta,
  type PendingBrowserCookieImport
} from '../../sessions/profiles/browser-session-meta-store'
import { isValidPersistedBrowserSessionProfile } from '../../sessions/profiles/browser-session-persisted-profile-validation'
import {
  applyScopedStagedCookieImport,
  prepareScopedCookieImage,
  isPermanentStagedCookieImportFailure,
  InvalidStagedCookieImportError,
  SCOPED_COOKIE_IMPORT_FORMAT
} from './browser-cookie-staged-import'
import { createChromiumCookieSnapshot } from '../chromium/chromium-cookie-snapshot'
import { resolveChromiumCookiesPath } from '../chromium/chromium-cookie-path'

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

function unlinkStagedCookieDb(stagedPath: string): void {
  let failure: unknown
  for (const suffix of ['', '.consumed', '-wal', '-shm', '-journal']) {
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
  return typeof entry !== 'string' &&
    (entry.format === SCOPED_COOKIE_IMPORT_FORMAT ||
      entry.format === PUBLISHING_FORMAT ||
      (entry.format === REPLAYING_FORMAT &&
        typeof entry.replayId === 'string' &&
        entry.replayId.length > 0))
    ? entry.path
    : null
}

const CONSUMED_FORMAT = 'consumed'
const PUBLISHING_FORMAT = 'publishing-v1'
const REPLAYING_FORMAT = 'replaying-v1'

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
  activeOrcaProfileId,
  tempRoot
}: PendingCookieImportTarget & { activeOrcaProfileId: string; tempRoot: string }): void {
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
      const entry = pendingCookieImports[partition]
      if (typeof entry === 'string' || entry.format !== CONSUMED_FORMAT) {
        invalidate(partition, path)
      }
      try {
        remove(partition, path)
      } catch {}
    }

    for (const [partition, pendingEntry] of pendingEntries) {
      if (
        !knownPartitions.has(partition) ||
        (typeof pendingEntry !== 'string' && pendingEntry.format === CONSUMED_FORMAT)
      ) {
        // Dropping metadata must not orphan a plaintext cookie DB or sidecar; retain until every file is absent.
        discardEntry(partition, typeof pendingEntry === 'string' ? pendingEntry : pendingEntry.path)
        continue
      }
      const scopedPath = scopedPendingPath(pendingEntry)
      const stagedPath = typeof pendingEntry === 'string' ? pendingEntry : scopedPath
      // Leave unknown formats pending for a newer build.
      if (!stagedPath) {
        continue
      }
      const publishing =
        typeof pendingEntry !== 'string' && pendingEntry.format === PUBLISHING_FORMAT
      const replayId =
        typeof pendingEntry !== 'string' && pendingEntry.format === REPLAYING_FORMAT
          ? pendingEntry.replayId
          : undefined
      let modifiedAt: number
      try {
        modifiedAt = statSync(stagedPath).mtimeMs
      } catch (error) {
        if (isMissingFileError(error)) {
          discardEntry(partition, stagedPath)
        }
        continue
      }

      let applied = false
      const expired = Date.now() - modifiedAt >= 14 * 24 * 60 * 60 * 1_000
      try {
        const partitionDir = join(
          app.getPath('userData'),
          'Partitions',
          partition.replace('persist:', '')
        )
        const existing = resolveChromiumCookiesPath(partitionDir)
        if ((publishing && existing) || (replayId && !existing)) {
          // A published or removed jar must never be repopulated by a previous attempt.
          discardEntry(partition, stagedPath)
          continue
        }
        const liveCookiesPath = existing ?? join(partitionDir, 'Cookies')
        mkdirSync(dirname(liveCookiesPath), { recursive: true })
        // Never let SQLite read a partial stage, or pair a new DB with a live sidecar.
        const image = createChromiumCookieSnapshot(stagedPath, {
          deferOnRollbackJournal: true,
          tempRoot
        })
        try {
          if (!prepareScopedCookieImage(image.databasePath, !existing)) {
            if (!scopedPath && !expired) {
              continue
            }
            throw new InvalidStagedCookieImportError('Cookie import is missing its scope marker')
          }
          for (const suffix of ['-wal', '-shm', '-journal']) {
            try {
              statSync(liveCookiesPath + suffix)
              if (!existing) {
                throw new Error('browser_cookie_live_sidecar_present')
              }
            } catch (error) {
              if (!isMissingFileError(error)) {
                throw error
              }
            }
          }
          if (existing) {
            const id = replayId ?? randomUUID()
            if (!replayId) {
              pendingCookieImports[partition] = {
                format: REPLAYING_FORMAT,
                path: stagedPath,
                replayId: id
              }
              persist()
            }
            applied = applyScopedStagedCookieImport(existing, image.databasePath, id)
          } else {
            pendingCookieImports[partition] = { format: PUBLISHING_FORMAT, path: stagedPath }
            persist()
            linkSync(image.databasePath, liveCookiesPath)
            applied = true
            syncDirectoryDurablySync(dirname(liveCookiesPath))
          }
        } finally {
          image.cleanup()
        }
        discardEntry(partition, stagedPath)
      } catch (error) {
        if (applied || isPermanentStagedCookieImportFailure(error) || expired) {
          discardEntry(partition, stagedPath)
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
  requireCleanup,
  consumeOnly
}: PendingCookieImportTarget & {
  partition: string
  requireCleanup?: boolean
  consumeOnly?: boolean
}): void {
  const { pendingCookieImports, invalidate, remove, persist } = openPendingImports({
    resolveMetadataPath,
    defaultPartition
  })
  const pendingEntry = pendingCookieImports[partition]
  if (!pendingEntry) {
    return
  }
  const stagedPath = typeof pendingEntry === 'string' ? pendingEntry : pendingEntry.path
  if (typeof pendingEntry === 'string' || pendingEntry.format !== CONSUMED_FORMAT) {
    invalidate(partition, stagedPath)
  }
  if (consumeOnly) {
    return
  }
  remove(partition, stagedPath, !requireCleanup)
  // A busy file keeps its durable consumed entry for cleanup on the next launch.
  if (!pendingCookieImports[partition]) {
    persist()
  }
}
