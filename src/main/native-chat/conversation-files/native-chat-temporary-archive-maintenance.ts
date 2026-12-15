import { lstat, readdir, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { lock } from '../../../shared/filesystem/file-lock'
import { inspectAgentStorage } from './agent-storage-overview'
import { CHAT_FOLDER_NAME } from './native-chat-temporary-folder'
import {
  temporaryCheckoutArchiveRoot,
  TEMPORARY_CHECKOUT_ARCHIVE_NAME
} from './native-chat-temporary-archive-git'
import { openTemporaryCheckoutArchive } from './native-chat-temporary-checkout-archive'
import { compactTemporaryRecoveryArchive } from './native-chat-temporary-archive-compaction'
import {
  expireTemporaryRecoveryRecord,
  pruneTemporaryArchiveFiles,
  temporaryRecoveryRecords,
  TEMPORARY_ARCHIVE_PROFILE_BYTES,
  TEMPORARY_ARCHIVE_RETENTION_MS
} from './native-chat-temporary-archive-retention'
import { durableTemporaryArchiveFile } from './native-chat-temporary-archive-files'
import type { ChatTemporaryBudgetOptions } from './native-chat-temporary-budget'

export async function maintainTemporaryRecoveryArchives(
  stateDirectory: string,
  options: ChatTemporaryBudgetOptions,
  stopped: () => boolean
): Promise<{ migrated: number; expired: number; pending: boolean; bytes: number }> {
  const result = { migrated: 0, expired: 0, pending: false, bytes: 0 }
  const cancelled = () => options.signal?.aborted === true || options.isStopped?.() === true
  const root = temporaryCheckoutArchiveRoot(stateDirectory)
  const info = await lstat(root).catch(() => null)
  if (!info) {
    return result
  }
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new Error('Archive root is not a plain directory')
  }
  const limit = options.archiveBudgetBytes ?? TEMPORARY_ARCHIVE_PROFILE_BYTES
  const retention = options.archiveRetentionMs ?? TEMPORARY_ARCHIVE_RETENTION_MS
  if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(retention) || retention < 0) {
    throw new Error('Invalid archive retention policy')
  }
  const release = await lock(join(root, 'maintenance'), { realpath: false, retries: 0 })
  let migrationPending = false
  const held = options.cursor ? (options.cursor.archiveHeld ??= new Set()) : new Set<string>()
  try {
    const namespaces = (await readdir(root, { withFileTypes: true })).filter(
      (entry) => entry.isDirectory() && CHAT_FOLDER_NAME.test(entry.name)
    )
    for (const namespace of namespaces) {
      if (stopped()) {
        result.pending = true
        break
      }
      if (options.sessionKeys && !options.sessionKeys.has(namespace.name)) {
        continue
      }
      const archive = await openTemporaryCheckoutArchive(
        stateDirectory,
        namespace.name,
        options.runGit,
        options.publishedRepositories
      )
      try {
        const compacted = await compactTemporaryRecoveryArchive(
          archive,
          options.minimumFreeBytes ?? 40 * 1024 ** 3,
          cancelled,
          options.dependencyRoots ?? [
            join(stateDirectory, 'chat-temporary'),
            join(stateDirectory, 'chat-scratch'),
            join(homedir(), 'Developer'),
            join(homedir(), 'orca', 'workspaces')
          ],
          options.signal,
          options.onArchiveCompacted,
          held,
          options.onFailure,
          stopped
        )
        result.migrated += compacted.migrated
        migrationPending ||= compacted.pending
        const rows = await temporaryRecoveryRecords(archive.directory)
        if (rows.some((row) => row.needsCompaction)) {
          result.pending = true
        }
        for (const row of rows) {
          if (stopped()) {
            break
          }
          if (row.createdAt < (options.archiveNow ?? Date.now()) - retention) {
            await expireTemporaryRecoveryRecord(archive, row.path)
            result.expired++
          }
        }
        await pruneTemporaryArchiveFiles(archive, stopped)
      } finally {
        await archive.release()
      }
    }
    const usage = await inspectAgentStorage(root, options.signal, {
      maxEntries: 500_000,
      maxMs: 10_000
    })
    result.bytes = usage.totals.uniqueAllocatedBytes
    if (usage.partial) {
      result.pending = true
    }
    if (!migrationPending && !usage.partial && !stopped() && result.bytes > limit) {
      const candidates: {
        path: string
        createdAt: number
        version: number
        originalPath: string
        key: string
      }[] = []
      for (const namespace of namespaces) {
        if (options.sessionKeys && !options.sessionKeys.has(namespace.name)) {
          continue
        }
        const archive = join(root, namespace.name, TEMPORARY_CHECKOUT_ARCHIVE_NAME)
        for (const row of await temporaryRecoveryRecords(archive)) {
          candidates.push({ ...row, key: namespace.name })
        }
      }
      candidates.sort((a, b) => a.createdAt - b.createdAt || a.path.localeCompare(b.path))
      for (const row of candidates) {
        if (stopped() || result.bytes <= limit) {
          break
        }
        const archive = await openTemporaryCheckoutArchive(
          stateDirectory,
          row.key,
          options.runGit,
          options.publishedRepositories
        )
        try {
          await expireTemporaryRecoveryRecord(archive, row.path)
          await compactTemporaryRecoveryArchive(
            archive,
            options.minimumFreeBytes ?? 40 * 1024 ** 3,
            cancelled,
            options.dependencyRoots ?? [
              join(stateDirectory, 'chat-temporary'),
              join(stateDirectory, 'chat-scratch'),
              join(homedir(), 'Developer'),
              join(homedir(), 'orca', 'workspaces')
            ],
            options.signal,
            options.onArchiveCompacted,
            held,
            options.onFailure,
            stopped
          )
          await pruneTemporaryArchiveFiles(archive, stopped)
          result.expired++
        } finally {
          await archive.release()
        }
        const current = await inspectAgentStorage(root, options.signal, {
          maxEntries: 500_000,
          maxMs: 10_000
        })
        result.bytes = current.totals.uniqueAllocatedBytes
        if (current.partial) {
          result.pending = true
          break
        }
      }
    }
    const temporary = join(root, `policy-${randomUUID()}.json`)
    await durableTemporaryArchiveFile(
      temporary,
      JSON.stringify({
        sampledAt: Date.now(),
        bytes: result.bytes,
        budgetBytes: limit,
        retentionDays: retention / (24 * 60 * 60_000),
        migrated: result.migrated,
        expired: result.expired,
        pending: result.pending
      })
    )
    await rename(temporary, join(root, 'policy.json'))
    return result
  } finally {
    await release()
  }
}
