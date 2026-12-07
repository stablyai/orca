/**
 * On-disk API keys: names, hosts and rules sit in one sealed index; each value and note is sealed
 * on its own, bound to its kind and entry id, so a ciphertext copied under another entry won't open.
 * A missing file is an empty list; any other read or unseal failure fails closed and the file is
 * never rewritten. Sealing goes through the host's SecretStore, like the browser password vault.
 * Reads and writes wait off the main thread; ApiKeyStore runs them one at a time per file.
 */
import { readFile } from 'node:fs/promises'
import { readBrowserPasswordAgentAccess } from '../../shared/browser/passwords/browser-password-agent-access'
import { normalizeVaultScope } from '../../shared/agent-secrets/vault-scope'
import type {
  ApiKeyAttach,
  ApiKeyEntry,
  ApiKeyStoreFailure,
  ApiKeyStoreResult
} from '../../shared/api-keys/api-keys-types'
import { API_KEY_NOTE_MAX } from '../../shared/api-keys/api-key-validation'
import {
  API_KEY_DEFAULT_DAILY_LIMIT,
  API_KEY_DEFAULT_METHODS,
  isApiKeyDailyLimit,
  readApiKeyDayUsage,
  readApiKeyMethods
} from '../../shared/api-keys/api-key-use-limits'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import {
  browserPasswordProtectionFailure,
  type BrowserPasswordStoreFailure
} from '../browser-passwords/browser-password-vault-file'
import { writeCredentialEnvelope } from '../credentials/credential-file-io'

const FORMAT = 'orca-api-keys-v1'

export type ApiKeyVaultState = {
  entries: ApiKeyEntry[]
  /** entry id → base64 sealed value. */
  values: Record<string, string>
  /** entry id → base64 sealed note. */
  notes: Record<string, string>
}

export type ApiKeySealKind = 'api-key' | 'api-key-note'

export const EMPTY_API_KEY_VAULT: ApiKeyVaultState = {
  entries: [],
  values: {},
  notes: {}
}

export function apiKeysUnavailable(message: string): ApiKeyStoreFailure {
  return { ok: false, reason: 'unavailable', message }
}

const UNREADABLE = 'Saved API keys exist but could not be read.'
const UNSEALABLE = 'Saved API keys exist but could not be decrypted on this device.'
const ENCRYPTION_UNAVAILABLE = 'OS-backed encryption is unavailable.'

export function sealApiKeyValue(
  kind: ApiKeySealKind,
  id: string,
  plain: string
): ApiKeyStoreResult<string> {
  try {
    const payload = JSON.stringify([kind, id, plain])
    return {
      ok: true,
      value: getSecretStore().encryptString(payload).toString('base64')
    }
  } catch {
    return apiKeysUnavailable(ENCRYPTION_UNAVAILABLE)
  }
}

/** Seals `note` into `notes` under `id`; an empty note removes it, `undefined` leaves it. */
export function setSealedApiKeyNote(
  notes: Record<string, string>,
  id: string,
  note: string | undefined
): ApiKeyStoreResult<true> {
  if (note === undefined) {
    return { ok: true, value: true }
  }
  if (note === '') {
    delete notes[id]
    return { ok: true, value: true }
  }
  if (note.length > API_KEY_NOTE_MAX) {
    return {
      ok: false,
      reason: 'invalid',
      message: 'Note is longer than 4096 characters.'
    }
  }
  const sealed = sealApiKeyValue('api-key-note', id, note)
  if (!sealed.ok) {
    return sealed
  }
  notes[id] = sealed.value
  return { ok: true, value: true }
}

export function unsealApiKeyValue(
  kind: ApiKeySealKind,
  id: string,
  sealed: string | undefined
): ApiKeyStoreResult<string> {
  if (sealed === undefined) {
    return { ok: false, reason: 'not-found' }
  }
  try {
    const payload: unknown = JSON.parse(
      getSecretStore().decryptString(Buffer.from(sealed, 'base64'))
    )
    if (
      Array.isArray(payload) &&
      payload.length === 3 &&
      payload[0] === kind &&
      payload[1] === id &&
      typeof payload[2] === 'string'
    ) {
      return { ok: true, value: payload[2] }
    }
  } catch {
    // Falls through to unavailable, like a value bound to another entry.
  }
  return apiKeysUnavailable(UNSEALABLE)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readAttach(value: unknown): ApiKeyAttach | null {
  if (!isRecord(value)) {
    return null
  }
  if (value.kind === 'header' && typeof value.header === 'string') {
    const prefix = typeof value.prefix === 'string' && value.prefix ? value.prefix : undefined
    return {
      kind: 'header',
      header: value.header,
      ...(prefix ? { prefix } : {})
    }
  }
  return value.kind === 'query' && typeof value.param === 'string'
    ? { kind: 'query', param: value.param }
    : null
}

function readEntry(value: unknown): ApiKeyEntry | null {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.service !== 'string' ||
    !Array.isArray(value.allowedHosts) ||
    !value.allowedHosts.every((host) => typeof host === 'string') ||
    typeof value.envAllowed !== 'boolean' ||
    typeof value.createdAt !== 'number' ||
    typeof value.updatedAt !== 'number' ||
    !(value.lastUsedAt === null || typeof value.lastUsedAt === 'number')
  ) {
    return null
  }
  const attach = readAttach(value.attach)
  if (!attach) {
    return null
  }
  // A malformed or `ask` access reads as absent: a person confirms every agent use.
  const access = readBrowserPasswordAgentAccess(value.agentAccess)
  // Files saved before methods and a daily limit existed read with the defaults a new key gets.
  const methods = readApiKeyMethods(value.allowedMethods)
  const scope = value.scope !== undefined ? normalizeVaultScope(value.scope) : undefined
  return {
    id: value.id,
    name: value.name,
    service: value.service,
    allowedHosts: [...value.allowedHosts],
    attach,
    envAllowed: value.envAllowed,
    ...(typeof value.envName === 'string' ? { envName: value.envName } : {}),
    ...(access && access.mode !== 'ask' ? { agentAccess: access } : {}),
    allowedMethods: methods && methods.length > 0 ? methods : [...API_KEY_DEFAULT_METHODS],
    dailyLimit: isApiKeyDailyLimit(value.dailyLimit)
      ? value.dailyLimit
      : API_KEY_DEFAULT_DAILY_LIMIT,
    ...(scope && scope.kind !== 'global' ? { scope } : {}),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    lastUsedAt: value.lastUsedAt,
    usage: readApiKeyDayUsage(value.usage)
  }
}

function readSealedMap(value: unknown): Record<string, string> | null {
  if (!isRecord(value)) {
    return null
  }
  const map: Record<string, string> = {}
  for (const [id, sealed] of Object.entries(value)) {
    if (typeof sealed !== 'string') {
      return null
    }
    map[id] = sealed
  }
  return map
}

function parseState(text: string): ApiKeyVaultState | null {
  const value: unknown = JSON.parse(text)
  if (!isRecord(value) || value.version !== 1 || value.format !== FORMAT) {
    return null
  }
  const values = readSealedMap(value.values)
  const notes = readSealedMap(value.notes)
  if (typeof value.index !== 'string' || !values || !notes) {
    return null
  }
  const index: unknown = JSON.parse(
    getSecretStore().decryptString(Buffer.from(value.index, 'base64'))
  )
  if (!isRecord(index) || !Array.isArray(index.entries)) {
    return null
  }
  const entries = index.entries.map(readEntry)
  return entries.every((entry) => entry !== null) ? { entries, values, notes } : null
}

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

export async function readApiKeyVault(
  filePath: string
): Promise<ApiKeyStoreResult<ApiKeyVaultState>> {
  let text: string
  try {
    text = await readFile(filePath, 'utf8')
  } catch (error) {
    return isMissingFileError(error)
      ? { ok: true, value: EMPTY_API_KEY_VAULT }
      : apiKeysUnavailable(UNREADABLE)
  }
  // Why corrupt also fails closed: rewriting it would destroy whatever keys it still holds.
  try {
    const state = parseState(text)
    return state ? { ok: true, value: state } : apiKeysUnavailable(UNSEALABLE)
  } catch {
    return apiKeysUnavailable(UNSEALABLE)
  }
}

export async function writeApiKeyVault(
  filePath: string,
  state: ApiKeyVaultState
): Promise<ApiKeyStoreResult<true>> {
  try {
    const index = getSecretStore()
      .encryptString(JSON.stringify({ entries: state.entries }))
      .toString('base64')
    const persisted = {
      version: 1,
      format: FORMAT,
      index,
      values: state.values,
      notes: state.notes
    }
    await writeCredentialEnvelope(filePath, JSON.stringify(persisted))
    return { ok: true, value: true }
  } catch (error) {
    return apiKeysUnavailable(`Could not save API keys: ${String(error)}`)
  }
}

export function apiKeyFailureMessage(
  result: ApiKeyStoreFailure | BrowserPasswordStoreFailure
): string {
  return 'message' in result ? result.message : 'Saved API keys could not be read.'
}

/** The file as one queued call sees it; ApiKeyStore hands one out only inside its queue. */
export type ApiKeyVaultFile = {
  read: () => Promise<ApiKeyStoreResult<ApiKeyVaultState>>
  write: (state: ApiKeyVaultState) => Promise<ApiKeyStoreResult<true>>
}

/** With the OS protection the vault needs missing, every read fails closed before the file is opened. */
export function apiKeyVaultFile(filePath: string): ApiKeyVaultFile {
  return {
    read: async () => {
      const failure = browserPasswordProtectionFailure()
      return failure ? apiKeysUnavailable(apiKeyFailureMessage(failure)) : readApiKeyVault(filePath)
    },
    write: (state) => writeApiKeyVault(filePath, state)
  }
}
