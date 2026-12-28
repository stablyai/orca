import { writeSecureFileAsync } from '#shared/secure-storage/secure-file-async-write'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import { getSecretStore, hasSecretStore } from '../../../shared/secure-storage/secret-store'
import {
  OrcaCloudSessionStorageRefusedError,
  sealedStorageRefusal
} from './profile-cloud-session-sealing'
import { isUnreadableError, writeSecureJsonFile } from '../../../shared/secure-storage/secure-file'
import type {
  OrcaCloudCapabilities,
  OrcaCloudOrgSummary,
  OrcaCloudSessionPersistence
} from '../../../shared/orca-profiles/orca-profiles'
import { getOrcaProfileDirectory } from '../profile-storage-paths'
import { allowsPlaintextOrcaCloudSession } from '../cloud-auth/profile-cloud-auth-config'
import {
  decodeStoredOrcaCloudSession,
  decodeStoredOrcaCloudSessionForRead,
  sealedSessionFormat,
  type PersistedEncryptedSession,
  type PersistedPlaintextSession
} from './profile-cloud-session-codec'
import { observeActiveTeamSession } from '../cloud-auth/active-team-capabilities'
import type { OrcaCloudWakeToken } from './profile-cloud-session-exchange'

export type OrcaCloudSession = {
  accessToken: string
  refreshToken: string
  expiresAt: number
  capabilities: OrcaCloudCapabilities
  organizations?: OrcaCloudOrgSummary[]
  /** Whose tokens these are, so a profile linked to someone else never uses them. Absent on older files. */
  identity?: OrcaCloudSessionIdentity
  /** The last refresh's wake token, kept so a launch can dial before the next refresh. */
  wakeToken?: OrcaCloudWakeToken
}

export type OrcaCloudSessionIdentity = { userId: string; cloudProfileId: string }

export type OrcaCloudSessionReadResult =
  | { status: 'found'; session: OrcaCloudSession; persistence: OrcaCloudSessionPersistence }
  | { status: 'missing'; persistence: 'none' }
  | { status: 'decrypt-failed'; persistence: 'none'; error: string }
  /** Unlike decrypt-failed, unreadable proves nothing and must not authorize replacement. */
  | { status: 'unreadable'; persistence: 'none'; error: string }

type CachedOrcaCloudSession = {
  session: OrcaCloudSession
  persistence: Exclude<OrcaCloudSessionPersistence, 'none'>
}

const memorySessions = new Map<string, CachedOrcaCloudSession>()
export const MAX_MEMORY_CLOUD_SESSIONS = 64

function rememberMemorySession(key: string, session: CachedOrcaCloudSession): void {
  memorySessions.delete(key)
  memorySessions.set(key, session)
  while (memorySessions.size > MAX_MEMORY_CLOUD_SESSIONS) {
    const oldest = memorySessions.keys().next()
    if (oldest.done || oldest.value === key) {
      break
    }
    memorySessions.delete(oldest.value)
  }
}

export function orcaCloudSessionKey(profileId: string, userDataPath: string): string {
  return `${userDataPath}\0${profileId}`
}

export function getOrcaCloudSessionPath(profileId: string, userDataPath: string): string {
  return join(getOrcaProfileDirectory(profileId, userDataPath), 'account-session.json.enc')
}

// Disk may hold spent tokens: retry unsaved rotations on reads/quit until saved or superseded.
const unsavedRotations = new Map<string, { session: OrcaCloudSession; retry: () => void }>()
const saves = new Map<string, Promise<void>>()
const loads = new Map<string, Promise<OrcaCloudSession | undefined>>()

export function usesDesktopSessionPort(): boolean {
  return hasSecretStore() && !!getSecretStore().encryptStringAsync
}

function encryptedSession(cipher: Buffer): PersistedEncryptedSession {
  return {
    version: 1,
    format: sealedSessionFormat(getSecretStore()),
    savedAt: Date.now(),
    ciphertext: cipher.toString('base64')
  }
}

// The pending entry is also the write fence. A replacement supersedes it and sign-out removes it.
async function sealPendingSessions(key: string, path: string): Promise<void> {
  try {
    for (;;) {
      const pending = unsavedRotations.get(key)
      if (!pending) {
        return
      }
      const { session } = pending
      try {
        const secrets = getSecretStore()
        if (!secrets.encryptStringAsync || !secrets.isEncryptionAvailable('electron-sync')) {
          return
        }
        const cipher = await secrets.encryptStringAsync(JSON.stringify(session), 'electron-sync')
        const current = () => unsavedRotations.get(key) === pending
        if (current()) {
          await writeSecureFileAsync(path, JSON.stringify(encryptedSession(cipher), null, 2), {
            durable: 'compatible',
            shouldPublish: current,
            onPublished: () => {
              unsavedRotations.delete(key)
              rememberMemorySession(key, { session, persistence: 'encrypted' })
            }
          })
        }
      } catch {
        if (unsavedRotations.get(key) === pending) {
          // Keep the newest tokens for retry. A lost port says nothing about the existing file.
          return
        }
      }
    }
  } finally {
    saves.delete(key)
  }
}

export function currentDesktopSession(key: string): OrcaCloudSession | undefined {
  return unsavedRotations.get(key)?.session ?? memorySessions.get(key)?.session
}

export function pendingSessionSave(key: string): Promise<void> | undefined {
  return saves.get(key)
}

// A failed rotation must be retried before another request can spend it.
export function requireSavedSession(key: string): void {
  if (unsavedRotations.has(key)) {
    throw new Error('orca_cloud_session_save_failed')
  }
}

export async function settleSessionSaves(): Promise<void> {
  flushUnsavedOrcaCloudSessions()
  while (saves.size) {
    await Promise.all(saves.values())
  }
}

function writeOrcaCloudSession(
  profileId: string,
  userDataPath: string,
  session: OrcaCloudSession,
  requireSealed = false
): OrcaCloudSessionPersistence {
  const cacheKey = orcaCloudSessionKey(profileId, userDataPath)
  const secrets = getSecretStore()
  // Checked at write time: the store can change while a remote sign-in waits on the browser.
  const refusal = requireSealed ? sealedStorageRefusal(secrets) : null
  if (refusal) {
    throw new OrcaCloudSessionStorageRefusedError(refusal)
  }
  if (secrets.isEncryptionAvailable()) {
    writeSecureJsonFile(
      getOrcaCloudSessionPath(profileId, userDataPath),
      encryptedSession(secrets.encryptString(JSON.stringify(session)))
    )
    rememberMemorySession(cacheKey, { session, persistence: 'encrypted' })
    return 'encrypted'
  }

  if (allowsPlaintextOrcaCloudSession()) {
    const plaintext: PersistedPlaintextSession = {
      version: 1,
      format: 'dev-plaintext-v1',
      savedAt: Date.now(),
      session
    }
    writeSecureJsonFile(getOrcaCloudSessionPath(profileId, userDataPath), plaintext)
    rememberMemorySession(cacheKey, { session, persistence: 'dev-plaintext' })
    return 'dev-plaintext'
  }

  // Production refresh tokens must not fall back to plaintext; retain them in memory until restart.
  rememberMemorySession(cacheKey, { session, persistence: 'memory-only' })
  return 'memory-only'
}

export function saveOrcaCloudSession(
  profileId: string,
  userDataPath: string,
  session: OrcaCloudSession,
  options: { spentOnFailure?: boolean; requireSealed?: boolean } = {}
): OrcaCloudSessionPersistence {
  const key = orcaCloudSessionKey(profileId, userDataPath)
  if (usesDesktopSessionPort()) {
    const secrets = getSecretStore()
    const refusal = options.requireSealed ? sealedStorageRefusal(secrets) : null
    if (refusal) {
      throw new OrcaCloudSessionStorageRefusedError(refusal)
    }
    loads.delete(key)
    const persistence = secrets.isEncryptionAvailable('electron-sync') ? 'encrypted' : 'memory-only'
    rememberMemorySession(key, { session, persistence })
    if (persistence === 'memory-only') {
      unsavedRotations.delete(key)
      observeActiveTeamSession(userDataPath, profileId, session)
      return persistence
    }
    const retry = () => {
      if (!saves.has(key)) {
        const path = getOrcaCloudSessionPath(profileId, userDataPath)
        saves.set(
          key,
          Promise.resolve().then(() => sealPendingSessions(key, path))
        )
      }
    }
    unsavedRotations.set(key, { session, retry })
    retry()
    observeActiveTeamSession(userDataPath, profileId, session)
    return persistence
  }
  try {
    const persistence = writeOrcaCloudSession(
      profileId,
      userDataPath,
      session,
      options.requireSealed
    )
    unsavedRotations.delete(key)
    observeActiveTeamSession(userDataPath, profileId, session)
    return persistence
  } catch (error) {
    if (!options.spentOnFailure) {
      throw error
    }
    // Losing rotated tokens would replay spent disk tokens and risk revoking the family.
    unsavedRotations.set(key, {
      session,
      retry: () => {
        try {
          writeOrcaCloudSession(profileId, userDataPath, session)
          unsavedRotations.delete(key)
        } catch {
          // Retry on the next read or quit flush.
        }
      }
    })
    observeActiveTeamSession(userDataPath, profileId, session)
    try {
      rmSync(getOrcaCloudSessionPath(profileId, userDataPath), { force: true })
    } catch {
      // A spent token left on disk costs one sign-in after restart, never a loop.
    }
    return 'memory-only'
  }
}

export function flushUnsavedOrcaCloudSessions(): void {
  for (const pending of unsavedRotations.values()) {
    pending.retry()
  }
}

export function readOrcaCloudSession(
  profileId: string,
  userDataPath: string
): OrcaCloudSessionReadResult {
  const cacheKey = orcaCloudSessionKey(profileId, userDataPath)
  unsavedRotations.get(cacheKey)?.retry()
  const unsaved = unsavedRotations.get(cacheKey)
  if (unsaved) {
    return {
      status: 'found',
      session: unsaved.session,
      persistence: saves.has(cacheKey) ? 'encrypted' : 'memory-only'
    }
  }
  const memorySession = memorySessions.get(cacheKey)
  if (memorySession) {
    memorySessions.delete(cacheKey)
    memorySessions.set(cacheKey, memorySession)
    return {
      status: 'found',
      session: memorySession.session,
      persistence: memorySession.persistence
    }
  }

  const path = getOrcaCloudSessionPath(profileId, userDataPath)
  if (!existsSync(path)) {
    return { status: 'missing', persistence: 'none' }
  }

  try {
    if (usesDesktopSessionPort()) {
      return unreadableSession()
    }
    const result = decodeStoredOrcaCloudSession(readFileSync(path, 'utf-8'))
    if (result.status === 'found' && result.persistence !== 'none') {
      rememberMemorySession(cacheKey, { session: result.session, persistence: result.persistence })
    }
    return result
  } catch (error) {
    if (isUnreadableError(error)) {
      return unreadableSession()
    }
    const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
    return {
      status: 'decrypt-failed',
      persistence: 'none',
      error: translate(
        'orcaProfiles.session.errors.decryptFailed',
        'Could not decrypt saved Orca account session.'
      )
    }
  }
}

function unreadableSession(): OrcaCloudSessionReadResult {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  return {
    status: 'unreadable',
    persistence: 'none',
    error: translate(
      'orcaProfiles.session.errors.readFailed',
      'Cannot read the saved Orca account session: the read failed.'
    )
  }
}

export function loadDesktopSession(
  profileId: string,
  userDataPath: string
): Promise<OrcaCloudSession | undefined> | undefined {
  if (!usesDesktopSessionPort()) {
    return
  }
  const key = orcaCloudSessionKey(profileId, userDataPath)
  if (memorySessions.has(key) || unsavedRotations.has(key)) {
    return
  }
  const loading = loads.get(key)
  if (loading) {
    return loading
  }
  const load = readStoredTeamPolicySession(profileId, userDataPath).then((session) => {
    if (loads.get(key) !== load) {
      return undefined
    }
    loads.delete(key)
    if (session) {
      rememberMemorySession(key, { session, persistence: 'encrypted' })
      observeActiveTeamSession(userDataPath, profileId, session)
    }
    return session
  })
  loads.set(key, load)
  return load
}

export async function readStoredTeamPolicySession(
  profileId: string,
  userDataPath: string
): Promise<OrcaCloudSession | undefined> {
  try {
    const contents = await readFile(getOrcaCloudSessionPath(profileId, userDataPath), 'utf-8')
    const decoded = decodeStoredOrcaCloudSessionForRead(contents)
    const result = decoded instanceof Promise ? await decoded : decoded
    return result.status === 'found' ? result.session : undefined
  } catch {
    return undefined
  }
}

export function clearOrcaCloudSession(profileId: string, userDataPath: string): void {
  const key = orcaCloudSessionKey(profileId, userDataPath)
  loads.delete(key)
  unsavedRotations.delete(key)
  memorySessions.delete(key)
  observeActiveTeamSession(userDataPath, profileId, undefined)
  rmSync(getOrcaCloudSessionPath(profileId, userDataPath), { force: true })
}
