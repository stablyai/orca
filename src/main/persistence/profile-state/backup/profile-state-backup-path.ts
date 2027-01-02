import { profileStateDatabaseFiles } from '../database/profile-state-storage-classification'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

export const PROFILE_STATE_BACKUP_ID_PATTERN =
  /^([1-9][0-9]*)-([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/

export type ProfileStateDatabaseBackup = {
  id: string
  path: string
  createdAtMs: number
}

export function createProfileStateDatabaseBackupId(now = Date.now()): string {
  if (!Number.isSafeInteger(now) || now <= 0) {
    throw new Error('Profile state backup timestamp must be a positive safe integer')
  }
  return `${now}-${randomUUID()}`
}

export function profileStateDatabaseBackupPath(databaseFile: string, id: string): string {
  if (parseBackupCreatedAt(id) === undefined) {
    throw new Error('Profile state backup ID is invalid')
  }
  return `${databaseFile}.backup.${id}.db`
}

/** Enumerate immutable artifacts even when the primary cannot open. */
export function profileStateDatabaseBackups(
  databaseFile: string
): readonly ProfileStateDatabaseBackup[] {
  let entries: string[]
  try {
    entries = readdirSync(dirname(databaseFile))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  }
  return parseBackupEntries(databaseFile, entries)
}

export async function profileStateDatabaseBackupsAsync(
  databaseFile: string
): Promise<readonly ProfileStateDatabaseBackup[]> {
  try {
    return parseBackupEntries(databaseFile, await readdir(dirname(databaseFile)))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  }
}

function parseBackupEntries(
  databaseFile: string,
  entries: readonly string[]
): readonly ProfileStateDatabaseBackup[] {
  const directory = dirname(databaseFile)
  const prefix = `${basename(databaseFile)}.backup.`
  return entries
    .flatMap((name) => {
      if (typeof name !== 'string' || !name.startsWith(prefix) || !name.endsWith('.db')) {
        return []
      }
      const id = name.slice(prefix.length, -3)
      const createdAtMs = parseBackupCreatedAt(id)
      return createdAtMs === undefined ? [] : [{ id, path: join(directory, name), createdAtMs }]
    })
    .sort((left, right) => right.createdAtMs - left.createdAtMs || right.id.localeCompare(left.id))
}

function parseBackupCreatedAt(id: string): number | undefined {
  const match = PROFILE_STATE_BACKUP_ID_PATTERN.exec(id)
  const timestamp = match ? Number(match[1]) : 0
  return Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : undefined
}

/** External writers can create sidecars beside otherwise immutable backups. */
export function profileStateDatabaseBackupFiles(databaseFile: string): readonly string[] {
  return profileStateDatabaseBackups(databaseFile).flatMap(({ path }) =>
    profileStateDatabaseFiles(path).filter(existsSync)
  )
}
