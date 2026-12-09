import { temporaryArchiveRestoredRoots } from './native-chat-temporary-restore-leases'
import { lstat, rm } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { restoreTemporaryCheckoutArchive } from './native-chat-temporary-checkout-restore'
import { inspectTemporaryCheckoutForArchive } from './native-chat-temporary-checkout-inspection'
import { archiveCompactTemporaryCheckout } from './native-chat-temporary-compact-archive'
import {
  expireTemporaryRecoveryRecord,
  temporaryRecoveryRecords
} from './native-chat-temporary-archive-retention'
import type { TemporaryCheckoutArchive } from './native-chat-temporary-checkout-archive'
import { temporaryGitDependents } from './native-chat-temporary-dependency-graph'

export async function compactTemporaryRecoveryArchive(
  archive: TemporaryCheckoutArchive,
  reserve: number,
  stopped: () => boolean,
  dependencyRoots: readonly string[],
  signal?: AbortSignal,
  onCompacted?: (source: string, record: string) => void,
  held = new Set<string>(),
  onFailure?: (path: string, error: unknown) => void,
  stopSelecting = stopped
): Promise<{ migrated: number; pending: boolean }> {
  let migrated = 0
  let attempted = 0
  let pending = false
  for (const row of await temporaryRecoveryRecords(archive.directory)) {
    if (!row.needsCompaction || held.has(row.path)) {
      continue
    }
    if (stopSelecting() || attempted >= 2) {
      pending = true
      break
    }
    attempted++
    const staging = join(archive.directory, `.compact-${randomUUID()}`)
    try {
      await restoreTemporaryCheckoutArchive(row.path, staging, archive.git, false, reserve, true)
      const snapshot = await inspectTemporaryCheckoutForArchive(
        staging,
        archive.directory,
        Date.now() + 1000,
        0,
        archive.git,
        stopped
      )
      const saved = await archiveCompactTemporaryCheckout(
        staging,
        snapshot,
        archive,
        reserve,
        stopped,
        {
          originalPath: row.originalPath,
          createdAt: row.createdAt
        }
      )
      archive.assertLocked()
      await expireTemporaryRecoveryRecord(archive, row.path)
      migrated++
      onCompacted?.(row.path, saved.recordPath)
    } catch (error) {
      if (stopped()) {
        throw error
      }
      held.add(row.path)
      onFailure?.(row.path, error)
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  }
  if (!(await temporaryRecoveryRecords(archive.directory)).some((row) => row.version === 1)) {
    const store = join(archive.directory, 'store.git')
    if (await lstat(store).catch(() => null)) {
      const dependents = await temporaryGitDependents(
        [
          ...dependencyRoots,
          dirname(archive.directory),
          ...(await temporaryArchiveRestoredRoots(archive.directory))
        ],
        [store],
        undefined,
        signal
      )
      if (!dependents.size) {
        archive.assertLocked()
        for (const name of ['store.git', 'verified.git', 'bundles']) {
          await rm(join(archive.directory, name), { recursive: true, force: true })
        }
      }
    }
  }
  return { migrated, pending }
}
