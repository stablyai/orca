import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getOrcaProfileDirectory } from '../orca-profiles/profile-storage-paths'
import { renameFileWithWindowsRetryAsync } from '../../shared/file-write/windows-retry-file-operations'
import {
  DEFAULT_SETTINGS_SYNC_CATEGORIES,
  SETTINGS_SYNC_CATEGORIES,
  type SettingsSyncBackupSummary,
  type SettingsSyncCategories,
  type SettingsSyncPayload
} from '../../shared/settings-sync/settings-sync-types'

const MAX_UNPINNED_BACKUPS = 20
const MAX_PINNED_BACKUPS = 5
const MIN_UNPINNED_FLOOR = 10
const BACKUP_RETENTION_MS = 30 * 24 * 60 * 60_000
const BACKUP_ID_RE = /^[0-9a-zA-Z_-]{8,64}$/

export type SettingsSyncBackupFile = {
  version: 1
  id: string
  userId: string
  createdAt: number
  revision: number
  syncGeneration: number
  reason: SettingsSyncBackupSummary['reason']
  pinned: boolean
  changedKeyCount: number
  categories: SettingsSyncCategories
  ignoredKeys?: string[]
  payload: SettingsSyncPayload
}

function getBackupsDir(userDataPath: string, profileId: string): string {
  return join(getOrcaProfileDirectory(profileId, userDataPath), 'settings-sync-backups')
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
}

function normalizeCategories(raw: unknown): SettingsSyncCategories {
  const result = { ...DEFAULT_SETTINGS_SYNC_CATEGORIES }
  if (!isRecord(raw)) {
    return result
  }
  for (const cat of SETTINGS_SYNC_CATEGORIES) {
    if (typeof raw[cat] === 'boolean') {
      result[cat] = raw[cat]
    }
  }
  return result
}

function parseBackupFile(raw: unknown): SettingsSyncBackupFile | null {
  if (!isRecord(raw) || raw.version !== 1) {
    return null
  }
  if (
    typeof raw.id !== 'string' ||
    !BACKUP_ID_RE.test(raw.id) ||
    typeof raw.userId !== 'string' ||
    typeof raw.createdAt !== 'number' ||
    !Number.isSafeInteger(raw.createdAt) ||
    typeof raw.revision !== 'number' ||
    !isRecord(raw.payload) ||
    !isRecord(raw.payload.settings)
  ) {
    return null
  }
  const reason: SettingsSyncBackupSummary['reason'] =
    raw.reason === 'pre-pull' ||
    raw.reason === 'pre-conflict' ||
    raw.reason === 'pre-restore' ||
    raw.reason === 'manual'
      ? raw.reason
      : 'pre-pull'
  return {
    version: 1,
    id: raw.id,
    userId: raw.userId,
    createdAt: raw.createdAt,
    revision: raw.revision,
    syncGeneration:
      typeof raw.syncGeneration === 'number' && Number.isSafeInteger(raw.syncGeneration)
        ? raw.syncGeneration
        : 1,
    reason,
    pinned: raw.pinned === true,
    changedKeyCount:
      typeof raw.changedKeyCount === 'number' && Number.isSafeInteger(raw.changedKeyCount)
        ? raw.changedKeyCount
        : 0,
    categories: normalizeCategories(raw.categories),
    ...(Array.isArray(raw.ignoredKeys)
      ? { ignoredKeys: raw.ignoredKeys.filter((k): k is string => typeof k === 'string') }
      : {}),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Verified plain record with settings object above.
    payload: raw.payload as SettingsSyncPayload
  }
}

export async function saveSettingsSyncBackup(
  userDataPath: string,
  profileId: string,
  input: Omit<SettingsSyncBackupFile, 'version' | 'id'>
): Promise<SettingsSyncBackupSummary> {
  const dir = getBackupsDir(userDataPath, profileId)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const id = `${input.createdAt}-${randomBytes(6).toString('hex')}`
  const record: SettingsSyncBackupFile = { version: 1, id, ...input }
  const targetPath = join(dir, `${id}.json`)
  const tempPath = `${targetPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(tempPath, `${JSON.stringify(record, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx'
    })
    if (process.platform !== 'win32') {
      await chmod(tempPath, 0o600).catch(() => undefined)
    }
    await renameFileWithWindowsRetryAsync(tempPath, targetPath)
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    throw error
  }
  await pruneBackups(dir).catch(() => undefined)
  return {
    id: record.id,
    createdAt: record.createdAt,
    revision: record.revision,
    syncGeneration: record.syncGeneration,
    reason: record.reason,
    pinned: record.pinned,
    changedKeyCount: record.changedKeyCount,
    categories: record.categories
  }
}

async function readAllBackupsInDir(
  dir: string
): Promise<{ fileName: string; record: SettingsSyncBackupFile }[]> {
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return []
  }
  const results: { fileName: string; record: SettingsSyncBackupFile }[] = []
  for (const fileName of entries) {
    if (!fileName.endsWith('.json')) {
      continue
    }
    try {
      const text = await readFile(join(dir, fileName), 'utf8')
      const parsed = parseBackupFile(JSON.parse(text))
      if (parsed) {
        results.push({ fileName, record: parsed })
      }
    } catch {
      // Ignore corrupt backup files.
    }
  }
  return results.sort((a, b) => b.record.createdAt - a.record.createdAt)
}

async function pruneBackups(dir: string): Promise<void> {
  const all = await readAllBackupsInDir(dir)
  const cutoff = Date.now() - BACKUP_RETENTION_MS
  const pinned = all.filter((item) => item.record.pinned)
  const unpinned = all.filter((item) => !item.record.pinned)

  const toDelete: string[] = []
  for (let i = MAX_PINNED_BACKUPS; i < pinned.length; i += 1) {
    toDelete.push(pinned[i]!.fileName)
  }
  for (let i = 0; i < unpinned.length; i += 1) {
    const item = unpinned[i]!
    const tooMany = i >= MAX_UNPINNED_BACKUPS
    const expired = i >= MIN_UNPINNED_FLOOR && item.record.createdAt < cutoff
    if (tooMany || expired) {
      toDelete.push(item.fileName)
    }
  }
  await Promise.all(toDelete.map((name) => unlink(join(dir, name)).catch(() => undefined)))
}

export async function listSettingsSyncBackups(
  userDataPath: string,
  profileId: string,
  userId: string
): Promise<SettingsSyncBackupSummary[]> {
  const dir = getBackupsDir(userDataPath, profileId)
  const all = await readAllBackupsInDir(dir)
  return all
    .filter((item) => item.record.userId === userId)
    .map(({ record }) => ({
      id: record.id,
      createdAt: record.createdAt,
      revision: record.revision,
      syncGeneration: record.syncGeneration,
      reason: record.reason,
      pinned: record.pinned,
      changedKeyCount: record.changedKeyCount,
      categories: record.categories
    }))
}

export async function readSettingsSyncBackup(
  userDataPath: string,
  profileId: string,
  backupId: string,
  userId: string
): Promise<SettingsSyncBackupFile | null> {
  if (!BACKUP_ID_RE.test(backupId)) {
    return null
  }
  const dir = getBackupsDir(userDataPath, profileId)
  try {
    const text = await readFile(join(dir, `${backupId}.json`), 'utf8')
    const parsed = parseBackupFile(JSON.parse(text))
    if (!parsed || parsed.userId !== userId) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

export async function purgeSettingsSyncBackups(
  userDataPath: string,
  profileId: string
): Promise<void> {
  const dir = getBackupsDir(userDataPath, profileId)
  await rm(dir, { recursive: true, force: true }).catch(() => undefined)
}
