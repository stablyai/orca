import { randomBytes, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getOrcaProfileDirectory } from '../orca-profiles/profile-storage-paths'
import { renameFileWithWindowsRetryAsync } from '../../shared/file-write/windows-retry-file-operations'
import {
  DEFAULT_SETTINGS_SYNC_CATEGORIES,
  SETTINGS_SYNC_CATEGORIES,
  type SettingsSyncCategories,
  type SettingsSyncPayload,
  type SettingsSyncPendingConflicts,
  type SettingsSyncUpdatedBy
} from '../../shared/settings-sync/settings-sync-types'

const MAX_VALID_TIMESTAMP_MS = 8.64e15
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/
const IGNORED_KEY_RE = /^[A-Za-z0-9_.:/-]{1,450}$/

export type SettingsSyncBackupRecord = {
  createdAt: number
  revision: number
  syncGeneration?: number
  payload: SettingsSyncPayload
  categories?: SettingsSyncCategories
  ignoredKeys?: string[]
}

export type PersistedSettingsSyncState = {
  version: 1
  userId: string | null
  clientId: string
  deviceLabel: string | null
  enabled: boolean
  categories: SettingsSyncCategories
  ignoredKeys: string[]
  lastSyncGeneration: number
  lastSyncedRevision: number
  lastSyncedAt: number | null
  lastSyncedHash: string | null
  lastEtag: string | null
  lastRemoteUpdatedAt: number | null
  lastRemoteUpdatedBy: SettingsSyncUpdatedBy | null
  clearedRemotelyAt: number | null
  rateLimitUntil: number
  /** Enabled-category baseline actually synced on this computer. */
  baseSnapshot: SettingsSyncPayload | null
  /** Last full unfiltered (prototype-stripped) cloud snapshot to preserve disabled & v(N+1) keys. */
  lastRemoteSnapshot: SettingsSyncPayload | null
  lastBackupBeforePull: SettingsSyncBackupRecord | null
  pendingConflicts: SettingsSyncPendingConflicts | null
}

export function createDefaultPersistedSyncState(
  userId: string | null = null,
  clientId: string = randomUUID()
): PersistedSettingsSyncState {
  return {
    version: 1,
    userId,
    clientId,
    deviceLabel: null,
    enabled: false,
    categories: { ...DEFAULT_SETTINGS_SYNC_CATEGORIES },
    ignoredKeys: [],
    lastSyncGeneration: 0,
    lastSyncedRevision: 0,
    lastSyncedAt: null,
    lastSyncedHash: null,
    lastEtag: null,
    lastRemoteUpdatedAt: null,
    lastRemoteUpdatedBy: null,
    clearedRemotelyAt: null,
    rateLimitUntil: 0,
    baseSnapshot: null,
    lastRemoteSnapshot: null,
    lastBackupBeforePull: null,
    pendingConflicts: null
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

function normalizeIgnoredKeys(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item === 'string' && IGNORED_KEY_RE.test(item)) {
      seen.add(item)
    }
    if (seen.size >= 256) {
      break
    }
  }
  return Array.from(seen).sort()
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

function parsePendingConflicts(raw: unknown): SettingsSyncPendingConflicts | null {
  if (!isRecord(raw) || !Array.isArray(raw.items) || raw.items.length === 0) {
    return null
  }
  const detectedAt = validTimestamp(raw.detectedAt)
  if (
    detectedAt === null ||
    typeof raw.remoteSyncGeneration !== 'number' ||
    typeof raw.remoteRevision !== 'number' ||
    typeof raw.localFingerprint !== 'string'
  ) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Verified persisted conflict envelope structure.
  return raw as SettingsSyncPendingConflicts
}

export async function readPersistedSettingsSyncState(
  userDataPath: string,
  profileId: string
): Promise<PersistedSettingsSyncState> {
  const filePath = getSettingsSyncStatePath(userDataPath, profileId)
  let rawText: string
  try {
    rawText = await readFile(filePath, 'utf8')
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return createDefaultPersistedSyncState()
    }
    throw error
  }
  const raw: unknown = JSON.parse(rawText)
  if (!isRecord(raw) || raw.version !== 1) {
    throw new Error('Corrupt settings sync state file')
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
        ...(typeof backupRaw.syncGeneration === 'number'
          ? { syncGeneration: backupRaw.syncGeneration }
          : {}),
        payload: backupRaw.payload,
        ...(backupRaw.categories ? { categories: normalizeCategories(backupRaw.categories) } : {}),
        ...(Array.isArray(backupRaw.ignoredKeys)
          ? { ignoredKeys: normalizeIgnoredKeys(backupRaw.ignoredKeys) }
          : {})
      }
    }
  }
  const updatedByRaw = obj.lastRemoteUpdatedBy
  let lastRemoteUpdatedBy: SettingsSyncUpdatedBy | null = null
  if (isRecord(updatedByRaw)) {
    lastRemoteUpdatedBy = {
      ...(typeof updatedByRaw.clientId === 'string' && CLIENT_ID_RE.test(updatedByRaw.clientId)
        ? { clientId: updatedByRaw.clientId }
        : {}),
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
  const clientId =
    typeof obj.clientId === 'string' && CLIENT_ID_RE.test(obj.clientId)
      ? obj.clientId
      : randomUUID()
  return {
    version: 1,
    userId: typeof obj.userId === 'string' ? obj.userId : null,
    clientId,
    deviceLabel:
      typeof obj.deviceLabel === 'string' && obj.deviceLabel.trim().length > 0
        ? obj.deviceLabel.trim().slice(0, 60)
        : null,
    enabled: obj.enabled === true,
    categories: normalizeCategories(obj.categories),
    ignoredKeys: normalizeIgnoredKeys(obj.ignoredKeys),
    lastSyncGeneration:
      typeof obj.lastSyncGeneration === 'number' &&
      Number.isSafeInteger(obj.lastSyncGeneration) &&
      obj.lastSyncGeneration >= 0
        ? obj.lastSyncGeneration
        : 0,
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
    clearedRemotelyAt: validTimestamp(obj.clearedRemotelyAt),
    rateLimitUntil: validTimestamp(obj.rateLimitUntil) ?? 0,
    baseSnapshot: isPayloadRecord(obj.baseSnapshot) ? obj.baseSnapshot : null,
    lastRemoteSnapshot: isPayloadRecord(obj.lastRemoteSnapshot) ? obj.lastRemoteSnapshot : null,
    lastBackupBeforePull,
    pendingConflicts: parsePendingConflicts(obj.pendingConflicts)
  }
}

const persistedStateWriteQueues = new Map<string, Promise<void>>()

export async function writePersistedSettingsSyncState(
  userDataPath: string,
  profileId: string,
  state: PersistedSettingsSyncState
): Promise<void> {
  const filePath = getSettingsSyncStatePath(userDataPath, profileId)
  const prev = persistedStateWriteQueues.get(filePath) ?? Promise.resolve()
  const next = prev
    .catch(() => undefined)
    .then(async () => {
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
    })
  persistedStateWriteQueues.set(filePath, next)
  try {
    await next
  } finally {
    if (persistedStateWriteQueues.get(filePath) === next) {
      persistedStateWriteQueues.delete(filePath)
    }
  }
}
