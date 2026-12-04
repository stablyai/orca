/**
 * The API key list for the active Orca profile. Settings adds, edits and deletes; main reads a value
 * only at the moment it attaches it to a request. Each call runs alone on the file, in the order calls
 * came in (`inCredentialFileOrder`), and every write rereads the file first in the same turn, so two
 * windows or two requests never overwrite each other's change with a stale copy. A file that fails to
 * read fails the call and is never written.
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
import { apiKeyValueProblem, checkApiKeyFields } from '../../shared/api-keys/api-key-validation'
import { apiKeyLocalDay, apiKeyUsesToday } from '../../shared/api-keys/api-key-use-limits'
import { getBrowserPasswordVaultProfileDirectory } from '../browser-passwords/browser-password-vault-directory'
import { inCredentialFileOrder } from '../credentials/credential-file-io'
import {
  apiKeyFailureMessage,
  apiKeyVaultFile,
  sealApiKeyValue,
  setSealedApiKeyNote,
  unsealApiKeyValue,
  type ApiKeyVaultFile
} from './api-key-vault-file'
import { sameApiKeyReach, withoutAskAccess } from './api-key-reach'

/** Today's count after a use was counted, or the count that is already at the key's limit. */
export type ApiKeyUseCount =
  | { ok: true; count: number }
  | { ok: false; reason: 'over-limit'; count: number; limit: number }
  | ApiKeyStoreFailure

/** `within-limit`: the key's daily limit as stored when the use is counted applies. */
export type ApiKeyUseLimit = 'within-limit' | 'no-limit'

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

  async status(): Promise<ApiKeysStatus> {
    const read = await this.inOrder((file) => file.read())
    return read.ok ? { available: true } : { available: false, reason: apiKeyFailureMessage(read) }
  }

  async list(): Promise<ApiKeyStoreResult<ApiKeyEntry[]>> {
    const read = await this.inOrder((file) => file.read())
    return read.ok ? { ok: true, value: read.value.entries } : read
  }

  async byName(name: string): Promise<ApiKeyStoreResult<ApiKeyEntry>> {
    const list = await this.list()
    if (!list.ok) {
      return list
    }
    const entry = list.value.find((candidate) => candidate.name === name)
    return entry ? { ok: true, value: entry } : { ok: false, reason: 'not-found' }
  }

  /** The plain value, for main to use now. Never cached. */
  async value(id: string): Promise<ApiKeyStoreResult<string>> {
    const read = await this.inOrder((file) => file.read())
    return read.ok ? unsealApiKeyValue('api-key', id, read.value.values[id]) : read
  }

  /**
   * The key as it is now and its plain value, from one read, for a send: a host or slot checked on an
   * older copy of the key must never carry a value saved since.
   */
  async valueWithEntry(
    id: string
  ): Promise<ApiKeyStoreResult<{ entry: ApiKeyEntry; value: string }>> {
    const read = await this.inOrder((file) => file.read())
    if (!read.ok) {
      return read
    }
    const entry = read.value.entries.find((candidate) => candidate.id === id)
    if (!entry) {
      return { ok: false, reason: 'not-found' }
    }
    const value = unsealApiKeyValue('api-key', id, read.value.values[id])
    return value.ok ? { ok: true, value: { entry, value: value.value } } : value
  }

  async note(id: string): Promise<ApiKeyStoreResult<string>> {
    const read = await this.inOrder((file) => file.read())
    if (!read.ok) {
      return read
    }
    const sealed = read.value.notes[id]
    return sealed === undefined
      ? { ok: true, value: '' }
      : unsealApiKeyValue('api-key-note', id, sealed)
  }

  add(input: ApiKeyAddInput): Promise<ApiKeySaveResult> {
    return this.inOrder((file) => this.addIn(file, input))
  }

  private async addIn(file: ApiKeyVaultFile, input: ApiKeyAddInput): Promise<ApiKeySaveResult> {
    const read = await file.read()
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
    const noteSet = setSealedApiKeyNote(notes, id, input.note)
    if (!noteSet.ok) {
      return noteSet
    }
    const written = await file.write({
      entries: [...read.value.entries, entry],
      values: { ...read.value.values, [id]: sealed.value },
      notes
    })
    return written.ok ? { ok: true, entry } : written
  }

  /**
   * `weighed`: the copy of the key Settings weighed this save against when it decided whether to ask
   * the owner. A save is refused when the stored key's reach or limits differ from it by then, so a
   * form opened before another window took a bot off the list can't put the bot back unasked.
   */
  update(input: ApiKeyUpdateInput, weighed?: ApiKeyEntry): Promise<ApiKeySaveResult> {
    return this.inOrder((file) => this.updateIn(file, input, weighed))
  }

  private async updateIn(
    file: ApiKeyVaultFile,
    input: ApiKeyUpdateInput,
    weighed: ApiKeyEntry | undefined
  ): Promise<ApiKeySaveResult> {
    const read = await file.read()
    if (!read.ok) {
      return read
    }
    const current = read.value.entries.find((entry) => entry.id === input.id)
    if (!current) {
      return { ok: false, reason: 'not-found' }
    }
    if (weighed && !sameApiKeyReach(current, weighed)) {
      return {
        ok: false,
        reason: 'invalid',
        message:
          'This key was changed in another window while you edited it. Close and open it again.'
      }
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
    const noteSet = setSealedApiKeyNote(notes, current.id, input.note)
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
    const written = await file.write({
      entries: read.value.entries.map((candidate) =>
        candidate.id === current.id ? entry : candidate
      ),
      values,
      notes
    })
    return written.ok ? { ok: true, entry } : written
  }

  delete(id: string): Promise<ApiKeyStoreResult<true>> {
    return this.inOrder(async (file) => {
      const read = await file.read()
      if (!read.ok) {
        return read
      }
      if (!read.value.entries.some((entry) => entry.id === id)) {
        return { ok: false, reason: 'not-found' }
      }
      const { [id]: _value, ...values } = read.value.values
      const { [id]: _note, ...notes } = read.value.notes
      return file.write({
        entries: read.value.entries.filter((entry) => entry.id !== id),
        values,
        notes
      })
    })
  }

  /** Records a use; a failed write is only a stale "last used". */
  touch(id: string): Promise<void> {
    return this.inOrder(async (file) => {
      const read = await file.read()
      if (!read.ok || !read.value.entries.some((entry) => entry.id === id)) {
        return
      }
      const at = this.now()
      await file.write({
        ...read.value,
        entries: read.value.entries.map((entry) =>
          entry.id === id ? { ...entry, lastUsedAt: at } : entry
        )
      })
    })
  }

  /**
   * Counts one use on the user's local day and stamps lastUsedAt, in one read and write that no other
   * call on this file runs between, so two calls in flight can't both take the last use under the
   * limit. `within-limit` takes the limit from that same read, not from a copy the caller read
   * before it waited, so a limit Settings lowered meanwhile applies. A day already at it counts
   * nothing and says so.
   */
  countUse(id: string, limit: ApiKeyUseLimit): Promise<ApiKeyUseCount> {
    return this.inOrder((file) => this.countUseIn(file, id, limit))
  }

  private async countUseIn(
    file: ApiKeyVaultFile,
    id: string,
    limit: ApiKeyUseLimit
  ): Promise<ApiKeyUseCount> {
    const read = await file.read()
    if (!read.ok) {
      return read
    }
    const current = read.value.entries.find((entry) => entry.id === id)
    if (!current) {
      return { ok: false, reason: 'not-found' }
    }
    const at = this.now()
    const used = apiKeyUsesToday(current.usage, at)
    const cap = limit === 'within-limit' ? current.dailyLimit : null
    if (cap !== null && used >= cap) {
      return { ok: false, reason: 'over-limit', count: used, limit: cap }
    }
    const usage = { day: apiKeyLocalDay(at), count: used + 1 }
    const written = await file.write({
      ...read.value,
      entries: read.value.entries.map((entry) =>
        entry.id === id ? { ...entry, lastUsedAt: at, usage } : entry
      )
    })
    return written.ok ? { ok: true, count: usage.count } : written
  }

  /** Runs `run` alone on the file: calls queue in the order they came, failed ones included. */
  private inOrder<T>(run: (file: ApiKeyVaultFile) => Promise<T>): Promise<T> {
    const filePath = this.filePath()
    return inCredentialFileOrder(filePath, () => run(apiKeyVaultFile(filePath)))
  }
}

let shared: ApiKeyStore | null = null

export function apiKeyStore(): ApiKeyStore {
  shared ??= new ApiKeyStore()
  return shared
}
