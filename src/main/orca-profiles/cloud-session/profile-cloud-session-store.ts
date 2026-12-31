import { writeSecureFileAsync } from '#shared/secure-storage/secure-file-async-write'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { englishTranslate } from '#shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import { getSecretStore, hasSecretStore } from '#shared/secure-storage/secret-store'
import {
  OrcaCloudSessionStorageRefusedError,
  sealedStorageRefusal
} from './profile-cloud-session-sealing'
import { isUnreadableError, writeSecureJsonFile } from '#shared/secure-storage/secure-file'
import {
  MAX_MEMORY_CLOUD_SESSIONS,
  type OrcaCloudCapabilities,
  type OrcaCloudOrgSummary,
  type OrcaCloudSessionPersistence
} from '#shared/orca-profiles/orca-profiles'
import { normalizeProfileIndex } from '../profile-index-schema'
import { getOrcaProfileDirectory, getOrcaProfileIndexPath } from '../profile-storage-paths'
import { allowsPlaintextOrcaCloudSession } from '../cloud-auth/profile-cloud-auth-config'
import {
  decodeStoredOrcaCloudSession,
  decodeStoredOrcaCloudSessionForRead,
  isOrcaCloudSession,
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
  /** This computer's key as the sign-in service was last told it. */
  computerKey?: string
}

export type OrcaCloudSessionIdentity = { userId: string; cloudProfileId: string }

export type OrcaCloudSessionReadResult =
  | { status: 'found'; session: OrcaCloudSession; persistence: OrcaCloudSessionPersistence }
  | { status: 'missing'; persistence: 'none' }
  | { status: 'decrypt-failed'; persistence: 'none'; error: string }
  /** Unlike decrypt-failed, unreadable proves nothing and must not authorize replacement. */
  | { status: 'unreadable'; persistence: 'none'; error: string }

const memorySessions = new Map<string, OrcaCloudSessionReadResult>()

function rememberMemorySession(key: string, session: OrcaCloudSessionReadResult): void {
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

type DeferPublication = (publish: () => Promise<void>) => void
// Disk may hold spent tokens: retry unsaved rotations on reads/quit until saved or superseded.
const unsavedRotations = new Map<
  string,
  { session: OrcaCloudSession; retry: () => void; memoryOnly?: boolean; defer?: DeferPublication }
>()
const saves = new Map<string, Promise<void>>()
const loads = new Map<string, Promise<OrcaCloudSessionReadResult | undefined>>()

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
async function savePendingSessions(key: string, path: string): Promise<void> {
  try {
    for (;;) {
      const pending = unsavedRotations.get(key)
      if (!pending) {
        return
      }
      const { session } = pending
      try {
        const secrets = getSecretStore()
        const current = () => unsavedRotations.get(key) === pending
        if (pending.memoryOnly) {
          if (!secrets.sessionMemory) {
            return
          }
          const file = await sessionFileVersion(path)
          if (!current()) {
            continue
          }
          const publish = await secrets.sessionMemory.write(key, JSON.stringify({ session, file }))
          const commit = async () => {
            const evicted = await publish()
            if (evicted && memorySessions.get(evicted)?.persistence === 'memory-only') {
              memorySessions.delete(evicted)
            }
          }
          if (!current()) {
            continue
          }
          if (pending.defer) {
            pending.defer(async () => {
              try {
                await commit()
              } catch {
                // The profile is linked. Retry on the next read or flush unless already superseded.
                if (currentDesktopSession(key) === session) {
                  unsavedRotations.set(key, { session, retry: pending.retry, memoryOnly: true })
                }
              }
            })
          } else {
            await commit()
          }
          if (current()) {
            unsavedRotations.delete(key)
            rememberMemorySession(key, { status: 'found', session, persistence: 'memory-only' })
          }
          continue
        }
        if (!secrets.encryptStringAsync || !secrets.isEncryptionAvailable('electron-sync')) {
          return
        }
        const cipher = await secrets.encryptStringAsync(JSON.stringify(session), 'electron-sync')
        if (current()) {
          await writeSecureFileAsync(path, JSON.stringify(encryptedSession(cipher), null, 2), {
            durable: 'compatible',
            shouldPublish: current,
            onPublished: () => {
              unsavedRotations.delete(key)
              secrets.sessionMemory?.delete(key)
              rememberMemorySession(key, { status: 'found', session, persistence: 'encrypted' })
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
  const cached = unsavedRotations.get(key) ?? memorySessions.get(key)
  return cached && 'session' in cached ? cached.session : undefined
}

export async function awaitNewProfileSession(
  profileId: string,
  userDataPath: string
): Promise<void> {
  const key = orcaCloudSessionKey(profileId, userDataPath)
  await pendingSessionSave(key)
  if (unsavedRotations.has(key)) {
    throw new Error('orca_cloud_session_save_failed')
  }
}

export function pendingSessionSave(key: string): Promise<void> | undefined {
  return saves.get(key)
}

// A failed replacement never reached rename. Restore the original cache and any earlier retry.
export function captureSessionBeforeSignIn(profileId: string, userDataPath: string): () => boolean {
  const key = orcaCloudSessionKey(profileId, userDataPath)
  const pending = unsavedRotations.get(key)
  return () => {
    if (!unsavedRotations.delete(key)) {
      return false
    }
    if (pending) {
      unsavedRotations.set(key, pending)
    }
    observeActiveTeamSession(userDataPath, profileId, currentDesktopSession(key))
    return true
  }
}

export async function settleSessionSaves(): Promise<boolean> {
  flushUnsavedOrcaCloudSessions()
  while (saves.size) {
    await Promise.all(saves.values())
  }
  return unsavedRotations.size === 0
}

function writeOrcaCloudSession(
  profileId: string,
  userDataPath: string,
  session: OrcaCloudSession,
  requireSealed = false,
  defer?: DeferPublication
): OrcaCloudSessionPersistence {
  const cacheKey = orcaCloudSessionKey(profileId, userDataPath)
  const secrets = getSecretStore()
  // Checked at write time: the store can change while a remote sign-in waits on the browser.
  const refusal = requireSealed ? sealedStorageRefusal(secrets) : null
  if (refusal) {
    throw new OrcaCloudSessionStorageRefusedError(refusal)
  }
  if (secrets.encryptStringAsync) {
    loads.delete(cacheKey)
    const memoryOnly = !secrets.isEncryptionAvailable('electron-sync')
    if (!memoryOnly || secrets.sessionMemory) {
      // Pending entries take precedence on reads. Keep the previous cache until publication.
      const retry = () => {
        if (!saves.has(cacheKey)) {
          const path = getOrcaCloudSessionPath(profileId, userDataPath)
          saves.set(
            cacheKey,
            Promise.resolve().then(() => savePendingSessions(cacheKey, path))
          )
        }
      }
      unsavedRotations.set(cacheKey, { session, retry, memoryOnly, defer })
      retry()
      return memoryOnly ? 'memory-only' : 'encrypted'
    }
  } else if (secrets.isEncryptionAvailable()) {
    writeSecureJsonFile(
      getOrcaCloudSessionPath(profileId, userDataPath),
      encryptedSession(secrets.encryptString(JSON.stringify(session)))
    )
    rememberMemorySession(cacheKey, { status: 'found', session, persistence: 'encrypted' })
    return 'encrypted'
  }

  if (!secrets.encryptStringAsync && allowsPlaintextOrcaCloudSession()) {
    const plaintext: PersistedPlaintextSession = {
      version: 1,
      format: 'dev-plaintext-v1',
      savedAt: Date.now(),
      session
    }
    writeSecureJsonFile(getOrcaCloudSessionPath(profileId, userDataPath), plaintext)
    rememberMemorySession(cacheKey, { status: 'found', session, persistence: 'dev-plaintext' })
    return 'dev-plaintext'
  }

  // Production refresh tokens must not fall back to plaintext; retain them in memory until restart.
  unsavedRotations.delete(cacheKey)
  rememberMemorySession(cacheKey, { status: 'found', session, persistence: 'memory-only' })
  return 'memory-only'
}

export function saveOrcaCloudSession(
  profileId: string,
  userDataPath: string,
  session: OrcaCloudSession,
  options: { spentOnFailure?: boolean; requireSealed?: boolean; defer?: DeferPublication } = {}
): OrcaCloudSessionPersistence {
  const key = orcaCloudSessionKey(profileId, userDataPath)
  try {
    const persistence = writeOrcaCloudSession(
      profileId,
      userDataPath,
      session,
      options.requireSealed,
      options.defer
    )
    if (!saves.has(key)) {
      unsavedRotations.delete(key)
    }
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
      persistence: saves.has(cacheKey) && !unsaved.memoryOnly ? 'encrypted' : 'memory-only'
    }
  }
  const memorySession = memorySessions.get(cacheKey)
  if (memorySession) {
    memorySessions.delete(cacheKey)
    memorySessions.set(cacheKey, memorySession)
    return memorySession
  }
  if (usesDesktopSessionPort()) {
    return unreadableSession()
  }

  const path = getOrcaCloudSessionPath(profileId, userDataPath)
  if (!existsSync(path)) {
    return { status: 'missing', persistence: 'none' }
  }

  try {
    const result = decodeStoredOrcaCloudSession(readFileSync(path, 'utf-8'))
    if (result.status === 'found' && result.persistence !== 'none') {
      rememberMemorySession(cacheKey, result)
    }
    return result
  } catch (error) {
    return isUnreadableError(error) ? unreadableSession() : decryptFailed()
  }
}

function decryptFailed(): OrcaCloudSessionReadResult {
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
): Promise<OrcaCloudSessionReadResult | undefined> | undefined {
  const key = orcaCloudSessionKey(profileId, userDataPath)
  if (!usesDesktopSessionPort() || currentDesktopSession(key)) {
    return
  }
  const loading = loads.get(key)
  if (loading) {
    return loading
  }
  const memory = getSecretStore().sessionMemory
  const source = memory
    ? readMemorySession(memory.read(key), profileId, userDataPath, () => {
        if (loads.get(key) === load) {
          memory.delete(key)
        }
      })
    : readStoredTeamPolicySession(profileId, userDataPath)
  const load = source.then((result) => {
    if (loads.get(key) !== load) {
      return undefined
    }
    loads.delete(key)
    rememberMemorySession(key, result)
    if (result.status === 'found') {
      observeActiveTeamSession(userDataPath, profileId, result.session)
    }
    return result
  })
  loads.set(key, load)
  return load
}

// A successful encrypted rename supersedes memory even if its cleanup never reached the desktop.
async function sessionFileVersion(path: string): Promise<string | null> {
  try {
    const file = await stat(path, { bigint: true })
    return `${file.ino}:${file.mtimeNs}:${file.ctimeNs}`
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

async function readMemorySession(
  read: Promise<string | null>,
  profileId: string,
  userDataPath: string,
  discard: () => void
): Promise<OrcaCloudSessionReadResult> {
  try {
    const value = await read
    if (value === null) {
      return await readStoredTeamPolicySession(profileId, userDataPath)
    }
    const { session, file }: { session: unknown; file: unknown } = JSON.parse(value)
    if (!isOrcaCloudSession(session)) {
      return unreadableSession()
    }
    if (file !== (await sessionFileVersion(getOrcaCloudSessionPath(profileId, userDataPath)))) {
      discard()
      return await readStoredTeamPolicySession(profileId, userDataPath)
    }
    const index = normalizeProfileIndex(
      JSON.parse(await readFile(getOrcaProfileIndexPath(userDataPath), 'utf8'))
    )
    if (!index) {
      return unreadableSession()
    }
    const cloud = index.profiles.find((p) => p.id === profileId)?.cloud
    if (
      !cloud ||
      cloud.unexpectedSignoutEventId ||
      session.identity?.userId !== cloud.userId ||
      session.identity.cloudProfileId !== cloud.cloudProfileId
    ) {
      discard()
      return { status: 'missing', persistence: 'none' }
    }
    return { status: 'found', session, persistence: 'memory-only' }
  } catch {
    return unreadableSession()
  }
}

export async function readStoredTeamPolicySession(
  profileId: string,
  userDataPath: string
): Promise<OrcaCloudSessionReadResult> {
  let contents: string
  try {
    contents = await readFile(getOrcaCloudSessionPath(profileId, userDataPath), 'utf-8')
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
      ? { status: 'missing', persistence: 'none' }
      : unreadableSession()
  }
  try {
    const decoded = decodeStoredOrcaCloudSessionForRead(contents)
    return decoded instanceof Promise ? await decoded : decoded
  } catch (error) {
    return error instanceof SyntaxError ||
      (error instanceof Error && error.message === 'secrets_unseal_failed')
      ? decryptFailed()
      : unreadableSession()
  }
}

export function clearOrcaCloudSession(profileId: string, userDataPath: string): void {
  const key = orcaCloudSessionKey(profileId, userDataPath)
  loads.delete(key)
  unsavedRotations.delete(key)
  memorySessions.delete(key)
  if (hasSecretStore()) {
    getSecretStore().sessionMemory?.delete(key)
  }
  observeActiveTeamSession(userDataPath, profileId, undefined)
  rmSync(getOrcaCloudSessionPath(profileId, userDataPath), { force: true })
}
