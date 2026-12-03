/**
 * The API key list for the active Orca profile. Settings adds, edits and deletes; main reads a value
 * only at the moment it attaches it to a request or puts it in an environment. Every write rereads the
 * file first, so two windows never overwrite each other's change with a stale copy.
 */
import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import { join } from 'node:path'
import type {
  ApiKeyAddInput,
  ApiKeyEntry,
  ApiKeySaveResult,
  ApiKeysStatus,
  ApiKeyStoreFailure,
  ApiKeyStoreResult,
  ApiKeyUpdateInput
} from '../../shared/api-keys/api-keys-types'
import {
  API_KEY_NOTE_MAX,
  apiKeyValueProblem,
  checkApiKeyFields
} from '../../shared/api-keys/api-key-validation'
import { apiKeyLocalDay, apiKeyUsesToday } from '../../shared/api-keys/api-key-use-limits'
import {
  browserPasswordProtectionFailure,
  type BrowserPasswordStoreFailure
} from '../browser-passwords/browser-password-vault-file'
import { getBrowserPasswordVaultProfileDirectory } from '../browser-passwords/browser-password-vault-directory'
import {
  apiKeysUnavailable,
  readApiKeyVault,
  sealApiKeyValue,
  unsealApiKeyValue,
  writeApiKeyVault,
  type ApiKeyVaultState
} from './api-key-vault-file'
import { withoutAskAccess } from './api-key-reach'

/** Today's count after a use was counted, or the count that is already at the limit. */
export type ApiKeyUseCount =
  | { ok: true; count: number }
  | { ok: false; reason: 'over-limit'; count: number }
  | ApiKeyStoreFailure

export const API_KEYS_DIRECTORY = 'api-keys'
export const API_KEYS_FILE = 'api-keys.json'

/** Beside the profile's saved logins: one list per Orca profile, shared by its browser profiles. */
export function apiKeysDirectory(): string {
  return join(
    getBrowserPasswordVaultProfileDirectory() ?? app.getPath('userData'),
    API_KEYS_DIRECTORY
  )
}

function defaultFilePath(): string {
  return join(apiKeysDirectory(), API_KEYS_FILE)
}

export class ApiKeyStore {
  constructor(
    private readonly filePath: () => string = defaultFilePath,
    private readonly now: () => number = Date.now,
    private readonly newId: () => string = randomUUID
  ) {}

  status(): ApiKeysStatus {
    const failure = browserPasswordProtectionFailure()
    if (failure) {
      return { available: false, reason: failureMessage(failure) }
    }
    const read = readApiKeyVault(this.filePath())
    return read.ok ? { available: true } : { available: false, reason: failureMessage(read) }
  }

  list(): ApiKeyStoreResult<ApiKeyEntry[]> {
    const read = this.read()
    return read.ok ? { ok: true, value: read.value.entries } : read
  }

  byName(name: string): ApiKeyStoreResult<ApiKeyEntry> {
    const list = this.list()
    if (!list.ok) {
      return list
    }
    const entry = list.value.find((candidate) => candidate.name === name)
    return entry ? { ok: true, value: entry } : { ok: false, reason: 'not-found' }
  }

  /** The plain value, for main to use now. Never cached. */
  value(id: string): ApiKeyStoreResult<string> {
    const read = this.read()
    return read.ok ? unsealApiKeyValue('api-key', id, read.value.values[id]) : read
  }

  note(id: string): ApiKeyStoreResult<string> {
    const read = this.read()
    if (!read.ok) {
      return read
    }
    const sealed = read.value.notes[id]
    return sealed === undefined
      ? { ok: true, value: '' }
      : unsealApiKeyValue('api-key-note', id, sealed)
  }

  add(input: ApiKeyAddInput): ApiKeySaveResult {
    const read = this.read()
    if (!read.ok) {
      return read
    }
    const checked = checkApiKeyFields(input)
    if (!checked.ok) {
      return { ok: false, reason: 'invalid', message: checked.message }
    }
    const valueProblem = apiKeyValueProblem(input.value)
    if (valueProblem) {
      return { ok: false, reason: 'invalid', message: valueProblem }
    }
    const fields = checked.fields
    if (read.value.entries.some((entry) => entry.name === fields.name)) {
      return {
        ok: false,
        reason: 'duplicate',
        message: `A key named ${fields.name} already exists.`
      }
    }
    const id = this.newId()
    const sealed = sealApiKeyValue('api-key', id, input.value)
    if (!sealed.ok) {
      return sealed
    }
    const at = this.now()
    const entry: ApiKeyEntry = {
      id,
      ...withoutAskAccess(fields),
      createdAt: at,
      updatedAt: at,
      lastUsedAt: null,
      usage: null
    }
    const notes = { ...read.value.notes }
    const noteSet = setNote(notes, id, input.note)
    if (!noteSet.ok) {
      return noteSet
    }
    const written = this.write({
      entries: [...read.value.entries, entry],
      values: { ...read.value.values, [id]: sealed.value },
      notes
    })
    return written.ok ? { ok: true, entry } : written
  }

  update(input: ApiKeyUpdateInput): ApiKeySaveResult {
    const read = this.read()
    if (!read.ok) {
      return read
    }
    const current = read.value.entries.find((entry) => entry.id === input.id)
    if (!current) {
      return { ok: false, reason: 'not-found' }
    }
    const checked = checkApiKeyFields(input)
    if (!checked.ok) {
      return { ok: false, reason: 'invalid', message: checked.message }
    }
    const fields = checked.fields
    if (read.value.entries.some((entry) => entry.id !== input.id && entry.name === fields.name)) {
      return {
        ok: false,
        reason: 'duplicate',
        message: `A key named ${fields.name} already exists.`
      }
    }
    const values = { ...read.value.values }
    if (input.value !== undefined) {
      const valueProblem = apiKeyValueProblem(input.value)
      if (valueProblem) {
        return { ok: false, reason: 'invalid', message: valueProblem }
      }
      const sealed = sealApiKeyValue('api-key', current.id, input.value)
      if (!sealed.ok) {
        return sealed
      }
      values[current.id] = sealed.value
    }
    const notes = { ...read.value.notes }
    const noteSet = setNote(notes, current.id, input.note)
    if (!noteSet.ok) {
      return noteSet
    }
    const entry: ApiKeyEntry = {
      id: current.id,
      ...withoutAskAccess(fields),
      createdAt: current.createdAt,
      updatedAt: this.now(),
      lastUsedAt: current.lastUsedAt,
      usage: current.usage
    }
    const written = this.write({
      entries: read.value.entries.map((candidate) =>
        candidate.id === current.id ? entry : candidate
      ),
      values,
      notes
    })
    return written.ok ? { ok: true, entry } : written
  }

  delete(id: string): ApiKeyStoreResult<true> {
    const read = this.read()
    if (!read.ok) {
      return read
    }
    if (!read.value.entries.some((entry) => entry.id === id)) {
      return { ok: false, reason: 'not-found' }
    }
    const { [id]: _value, ...values } = read.value.values
    const { [id]: _note, ...notes } = read.value.notes
    return this.write({
      entries: read.value.entries.filter((entry) => entry.id !== id),
      values,
      notes
    })
  }

  /** Records a use; a failed write is only a stale "last used". */
  touch(id: string): void {
    const read = this.read()
    if (!read.ok || !read.value.entries.some((entry) => entry.id === id)) {
      return
    }
    const at = this.now()
    this.write({
      ...read.value,
      entries: read.value.entries.map((entry) =>
        entry.id === id ? { ...entry, lastUsedAt: at } : entry
      )
    })
  }

  /**
   * Counts one use on the user's local day and stamps lastUsedAt, in one synchronous read and write,
   * so two calls in flight can't both take the last use under the limit. With a `limit`, a day already
   * at it counts nothing and says so.
   */
  countUse(id: string, limit: number | null): ApiKeyUseCount {
    const read = this.read()
    if (!read.ok) {
      return read
    }
    const current = read.value.entries.find((entry) => entry.id === id)
    if (!current) {
      return { ok: false, reason: 'not-found' }
    }
    const at = this.now()
    const used = apiKeyUsesToday(current.usage, at)
    if (limit !== null && used >= limit) {
      return { ok: false, reason: 'over-limit', count: used }
    }
    const usage = { day: apiKeyLocalDay(at), count: used + 1 }
    const written = this.write({
      ...read.value,
      entries: read.value.entries.map((entry) =>
        entry.id === id ? { ...entry, lastUsedAt: at, usage } : entry
      )
    })
    return written.ok ? { ok: true, count: usage.count } : written
  }

  private read(): ApiKeyStoreResult<ApiKeyVaultState> {
    const failure = browserPasswordProtectionFailure()
    return failure ? apiKeysUnavailable(failureMessage(failure)) : readApiKeyVault(this.filePath())
  }

  private write(state: ApiKeyVaultState): ApiKeyStoreResult<true> {
    return writeApiKeyVault(this.filePath(), state)
  }
}

function failureMessage(result: ApiKeyStoreFailure | BrowserPasswordStoreFailure): string {
  return 'message' in result ? result.message : 'Saved API keys could not be read.'
}

function setNote(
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

let shared: ApiKeyStore | null = null

export function apiKeyStore(): ApiKeyStore {
  shared ??= new ApiKeyStore()
  return shared
}
