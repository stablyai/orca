import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { lstat, readFile, readdir, rm, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { durableTemporaryArchiveFile } from './native-chat-temporary-archive-files'
import { parseCompactTemporaryRecoveryRecord } from './native-chat-temporary-recovery-validation'
import type { TemporaryCheckoutArchive } from './native-chat-temporary-checkout-archive'
import { syncDirectory } from '../../../shared/file-write/sync-directory'

export const TEMPORARY_ARCHIVE_RETENTION_MS = 30 * 24 * 60 * 60_000
export const TEMPORARY_ARCHIVE_PROFILE_BYTES = 10 * 1024 ** 3

export async function temporaryRecoveryRecords(archive: string): Promise<
  {
    path: string
    createdAt: number
    version: number
    originalPath: string
    needsCompaction: boolean
  }[]
> {
  const result: {
    path: string
    createdAt: number
    version: number
    originalPath: string
    needsCompaction: boolean
  }[] = []
  for (const entry of await readdir(join(archive, 'records'), { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[0-9a-f-]{36}$/.test(entry.name)) {
      throw new Error('Unverified archive record entry')
    }
    const path = join(archive, 'records', entry.name, 'record.json')
    const info = await lstat(path).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
    if (!info) {
      continue
    }
    if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024 ** 2) {
      throw new Error('Unverified archive record')
    }
    const record: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (
      !record ||
      typeof record !== 'object' ||
      !('version' in record) ||
      ![1, 2].includes(Number(record.version)) ||
      !('originalPath' in record) ||
      typeof record.originalPath !== 'string'
    ) {
      throw new Error('Unverified archive metadata')
    }
    const createdAt =
      record.version === 2
        ? parseCompactTemporaryRecoveryRecord(record).createdAt
        : info.birthtimeMs || info.mtimeMs
    const marker = join(path, '..', 'selection-revision')
    const selection = await lstat(marker).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
    if (selection && (!selection.isFile() || selection.isSymbolicLink() || selection.size > 64)) {
      throw new Error('Archive selection revision is unverified')
    }
    const needsCompaction =
      record.version === 1 || !selection || (await readFile(marker, 'utf8')) !== '2\n'
    result.push({
      path,
      createdAt,
      version: Number(record.version),
      originalPath: record.originalPath,
      needsCompaction
    })
  }
  return result.sort((a, b) => a.createdAt - b.createdAt || a.path.localeCompare(b.path))
}

export async function pruneTemporaryArchiveFiles(
  archive: TemporaryCheckoutArchive,
  stopped: () => boolean
): Promise<void> {
  archive.assertLocked()
  for (const entry of await readdir(join(archive.directory, 'records'), { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[0-9a-f-]{36}$/.test(entry.name)) {
      throw new Error('Unverified archive record directory')
    }
    const path = join(archive.directory, 'records', entry.name)
    const present = await lstat(join(path, 'record.json')).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
    if (!present) {
      archive.assertLocked()
      await rm(path, { recursive: true, force: false })
    }
  }
  const used = new Set<string>()
  const rows = await temporaryRecoveryRecords(archive.directory)
  for (const row of rows) {
    const value: unknown = JSON.parse(await readFile(row.path, 'utf8'))
    if (!value || typeof value !== 'object' || !('files' in value) || !Array.isArray(value.files)) {
      throw new Error('Cannot prove archive file reachability')
    }
    for (const entry of value.files) {
      const file: unknown = entry
      if (file && typeof file === 'object' && 'digest' in file) {
        if (typeof file.digest !== 'string' || !/^[0-9a-f]{64}$/.test(file.digest)) {
          throw new Error('Invalid archive digest')
        }
        used.add(file.digest)
      }
    }
  }
  const root = join(archive.directory, 'files')
  for (const prefix of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!prefix.isDirectory() || !/^[0-9a-f]{2}$/.test(prefix.name)) {
      throw new Error('Unverified archive file directory')
    }
    for (const entry of await readdir(join(root, prefix.name), { withFileTypes: true })) {
      if (stopped()) {
        return
      }
      archive.assertLocked()
      if (
        entry.isFile() &&
        /^[0-9a-f]{64}\.partial-[0-9a-f-]{36}$/.test(entry.name) &&
        entry.name.startsWith(prefix.name)
      ) {
        await rm(join(root, prefix.name, entry.name))
        continue
      }
      if (
        !entry.isFile() ||
        !/^[0-9a-f]{64}$/.test(entry.name) ||
        !entry.name.startsWith(prefix.name)
      ) {
        throw new Error('Unverified archive file payload')
      }
      if (!used.has(entry.name)) {
        await rm(join(root, prefix.name, entry.name))
      }
    }
  }
  const temporary = join(archive.directory, `INDEX-${randomUUID()}.jsonl`)
  await durableTemporaryArchiveFile(
    temporary,
    `${rows.map((row) => JSON.stringify({ at: new Date(row.createdAt).toISOString(), originalPath: row.originalPath, record: row.path })).join('\n')}\n`
  )
  await rename(temporary, join(archive.directory, 'INDEX.jsonl'))
  await syncDirectory(archive.directory)
}

export async function expireTemporaryRecoveryRecord(
  archive: TemporaryCheckoutArchive,
  path: string
): Promise<void> {
  archive.assertLocked()
  if (
    !path.startsWith(
      join(archive.directory, 'records') + (process.platform === 'win32' ? '\\' : '/')
    )
  ) {
    throw new Error('Archive expiration escapes its owned directory')
  }
  const directory = join(path, '..')
  const value: unknown = JSON.parse(await readFile(path, 'utf8'))
  if (
    value &&
    typeof value === 'object' &&
    'version' in value &&
    value.version === 1 &&
    'bundle' in value &&
    typeof value.bundle === 'string' &&
    /^bundles\/[0-9a-f-]{36}\.bundle$/.test(value.bundle)
  ) {
    await rm(join(archive.directory, value.bundle), { force: true })
  }
  await rm(directory, { recursive: true, force: false })
  await syncDirectory(join(archive.directory, 'records'))
}
