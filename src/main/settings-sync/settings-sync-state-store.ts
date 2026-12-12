import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getOrcaProfileDirectory } from '../orca-profiles/profile-storage-paths'
import { renameFileWithWindowsRetryAsync } from '../../shared/file-write/windows-retry-file-operations'
import {
  DEFAULT_SETTINGS_SYNC_CATEGORIES,
  SETTINGS_SYNC_CATEGORIES,
  type SettingsSyncCategories,
  type SettingsSyncPayload,
  type SettingsSyncUpdatedBy
} from '../../shared/settings-sync/settings-sync-types'

const MAX_VALID_TIMESTAMP_MS = 8.64e15

export type SettingsSyncBackupRecord = {
  createdAt: number
  revision: number
  payload: SettingsSyncPayload
  categories?: SettingsSyncCategories
}

export type PersistedSettingsSyncState = {
  version: 1
  userId: string | null
  enabled: boolean
  categories: SettingsSyncCategories
  lastSyncedRevision: number
  lastSyncedAt: number | null
  lastSyncedHash: string | null
  lastEtag: string | null
  lastRemoteUpdatedAt: number | null
  lastRemoteUpdatedBy: SettingsSyncUpdatedBy | null
  /** Enabled-category baseline actually synced on this computer. */
  baseSnapshot: SettingsSyncPayload | null
  /** Last full cloud snapshot (used to preserve disabled categories on 304 pushes). */
  lastRemoteSnapshot: SettingsSyncPayload | null
  lastBackupBeforePull: SettingsSyncBackupRecord | null
}

export function createDefaultPersistedSyncState(
  userId: string | null = null
): PersistedSettingsSyncState {
  return {
    version: 1,
    userId,
    enabled: false,
    categories: { ...DEFAULT_SETTINGS_SYNC_CATEGORIES },
    lastSyncedRevision: 0,
    lastSyncedAt: null,
    lastSyncedHash: null,
    lastEtag: null,
    lastRemoteUpdatedAt: null,
    lastRemoteUpdatedBy: null,
    baseSnapshot: null,
    lastRemoteSnapshot: null,
    lastBackupBeforePull: null
  }
}

export function getSettingsSyncStatePath(userDataPath: string, profileId: string): string {
  return join(getOrcaProfileDirectory(profileId, userDataPath), 'settings-sync-state.json')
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
    const val = raw[cat]
    if (typeof val === 'boolean') {
      result[cat] = val
    }
  }
  return result
}

function isPayloadRecord(raw: unknown): raw is SettingsSyncPayload {
  return isRecord(raw) && isRecord(raw.settings)
}

function validTimestamp(raw: unknown): number | null {
  return typeof raw === 'number' &&
    Number.isSafeInteger(raw) &&
    raw >= 0 &&
    raw <= MAX_VALID_TIMESTAMP_MS
    ? raw
    : null
}

export async function readPersistedSettingsSyncState(
  userDataPath: string,
  profileId: string
): Promise<PersistedSettingsSyncState> {
  const filePath = getSettingsSyncStatePath(userDataPath, profileId)
  let rawText: string
  try {
    rawText = await readFile(filePath, 'utf8')
  } catch {
    return createDefaultPersistedSyncState()
  }
  try {
    const raw: unknown = JSON.parse(rawText)
    if (!isRecord(raw) || raw.version !== 1) {
      return createDefaultPersistedSyncState()
    }
    const obj = raw
    const backupRaw = obj.lastBackupBeforePull
    let lastBackupBeforePull: SettingsSyncBackupRecord | null = null
    if (isRecord(backupRaw)) {
      const createdAt = validTimestamp(backupRaw.createdAt)
      if (
        createdAt !== null &&
        typeof backupRaw.revision === 'number' &&
        isPayloadRecord(backupRaw.payload)
      ) {
        lastBackupBeforePull = {
          createdAt,
          revision: backupRaw.revision,
          payload: backupRaw.payload,
          ...(backupRaw.categories ? { categories: normalizeCategories(backupRaw.categories) } : {})
        }
      }
    }
    const updatedByRaw = obj.lastRemoteUpdatedBy
    let lastRemoteUpdatedBy: SettingsSyncUpdatedBy | null = null
    if (isRecord(updatedByRaw)) {
      lastRemoteUpdatedBy = {
        machineLabel:
          typeof updatedByRaw.machineLabel === 'string'
            ? updatedByRaw.machineLabel.slice(0, 80)
            : null,
        platform:
          updatedByRaw.platform === 'darwin' ||
          updatedByRaw.platform === 'win32' ||
          updatedByRaw.platform === 'linux' ||
          updatedByRaw.platform === 'other'
            ? updatedByRaw.platform
            : null
      }
    }
    return {
      version: 1,
      userId: typeof obj.userId === 'string' ? obj.userId : null,
      enabled: obj.enabled === true,
      categories: normalizeCategories(obj.categories),
      lastSyncedRevision:
        typeof obj.lastSyncedRevision === 'number' &&
        Number.isSafeInteger(obj.lastSyncedRevision) &&
        obj.lastSyncedRevision >= 0
          ? obj.lastSyncedRevision
          : 0,
      lastSyncedAt: validTimestamp(obj.lastSyncedAt),
      lastSyncedHash: typeof obj.lastSyncedHash === 'string' ? obj.lastSyncedHash : null,
      lastEtag: typeof obj.lastEtag === 'string' ? obj.lastEtag : null,
      lastRemoteUpdatedAt: validTimestamp(obj.lastRemoteUpdatedAt),
      lastRemoteUpdatedBy,
      baseSnapshot: isPayloadRecord(obj.baseSnapshot) ? obj.baseSnapshot : null,
      lastRemoteSnapshot: isPayloadRecord(obj.lastRemoteSnapshot) ? obj.lastRemoteSnapshot : null,
      lastBackupBeforePull
    }
  } catch {
    return createDefaultPersistedSyncState()
  }
}

export async function writePersistedSettingsSyncState(
  userDataPath: string,
  profileId: string,
  state: PersistedSettingsSyncState
): Promise<void> {
  const filePath = getSettingsSyncStatePath(userDataPath, profileId)
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const tempPath = `${filePath}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`
  try {
    await writeFile(tempPath, `${JSON.stringify(state, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx'
    })
    if (process.platform !== 'win32') {
      await chmod(tempPath, 0o600).catch(() => undefined)
    }
    await renameFileWithWindowsRetryAsync(tempPath, filePath)
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    throw error
  }
}
