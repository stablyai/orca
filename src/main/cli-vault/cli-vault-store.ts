import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import { join } from 'node:path'
import { apiKeyLocalDay, apiKeyUsesToday } from '../../shared/api-keys/api-key-use-limits'
import {
  validateCliVaultCustomConfig,
  validateCliVaultProfileName,
  type CliVaultEntry,
  type CliVaultSaveResult,
  type CliVaultStatus,
  type CliVaultStoreFailure,
  type CliVaultStoreResult,
  type CliVaultUpdateInput,
  type CliVaultUpsertBundleInput
} from '../../shared/cli-vault/cli-vault-types'
import { getBrowserPasswordVaultProfileDirectory } from '../browser-passwords/browser-password-vault-directory'
import { inCredentialFileOrder } from '../credentials/credential-file-io'
import {
  buildUpdatedCliVaultEntry,
  buildUpsertedCliVaultEntry,
  sealCliVaultBundle
} from './cli-vault-bundle-seal'
import {
  cliVaultFailureMessage,
  cliVaultFile,
  unsealCliVaultFileBytes,
  type CliVaultBundleFiles,
  type CliVaultFileHandle
} from './cli-vault-file'

export const CLI_VAULT_DIRECTORY = 'cli-vault'
export const CLI_VAULT_FILE = 'cli-vault.json'

export type CliVaultUseCount =
  | { ok: true; count: number }
  | { ok: false; reason: 'over-limit'; count: number; limit: number }
  | CliVaultStoreFailure

export type { CliVaultUpsertBundleInput }

export function cliVaultDirectory(): string {
  return join(
    getBrowserPasswordVaultProfileDirectory() ?? app.getPath('userData'),
    CLI_VAULT_DIRECTORY
  )
}

function defaultFilePath(): string {
  return join(cliVaultDirectory(), CLI_VAULT_FILE)
}

export class CliVaultStore {
  constructor(
    private readonly filePath: () => string = defaultFilePath,
    private readonly now: () => number = Date.now,
    private readonly newId: () => string = randomUUID,
    private readonly openFile: (path: string) => CliVaultFileHandle = cliVaultFile
  ) {}

  async status(): Promise<CliVaultStatus> {
    const read = await this.inOrder((file) => file.read())
    return read.ok
      ? { available: true }
      : { available: false, reason: cliVaultFailureMessage(read) }
  }

  async list(): Promise<CliVaultStoreResult<CliVaultEntry[]>> {
    const read = await this.inOrder((file) => file.read())
    return read.ok ? { ok: true, value: read.value.entries } : read
  }

  async byName(name: string): Promise<CliVaultStoreResult<CliVaultEntry>> {
    const list = await this.list()
    if (!list.ok) {
      return list
    }
    const found = list.value.find((entry) => entry.name === name)
    return found ? { ok: true, value: found } : { ok: false, reason: 'not-found' }
  }

  /** Unseals the profile's credential bundle and returns both entry and file bytes from one read. */
  async readBundleWithEntry(id: string): Promise<
    CliVaultStoreResult<{
      entry: CliVaultEntry
      files: CliVaultBundleFiles
      bundleRevision: number
    }>
  > {
    const read = await this.inOrder((file) => file.read())
    if (!read.ok) {
      return read
    }
    const entry = read.value.entries.find((candidate) => candidate.id === id)
    const sealedFiles = entry ? read.value.bundles[id] : undefined
    if (!entry || !sealedFiles) {
      return { ok: false, reason: 'not-found' }
    }
    const files: CliVaultBundleFiles = {}
    for (const [relPath, sealed] of Object.entries(sealedFiles)) {
      const plain = unsealCliVaultFileBytes(id, relPath, sealed)
      if (!plain.ok) {
        return plain
      }
      files[relPath] = plain.value
    }
    return {
      ok: true,
      value: { entry, files, bundleRevision: entry.bundleRevision ?? entry.updatedAt }
    }
  }

  upsertBundle(input: CliVaultUpsertBundleInput): Promise<CliVaultSaveResult> {
    return this.inOrder(async (file) => {
      const nameError = validateCliVaultProfileName(input.name)
      if (nameError) {
        return { ok: false, reason: 'invalid', message: nameError }
      }
      if (input.provider === 'custom') {
        const customError = validateCliVaultCustomConfig(input.customConfig)
        if (customError) {
          return { ok: false, reason: 'invalid', message: customError }
        }
      }
      const read = await file.read()
      if (!read.ok) {
        return read
      }
      const normalizedName = input.name.trim()
      const existing = read.value.entries.find((entry) => entry.name === normalizedName)
      if (existing && existing.provider !== input.provider) {
        return {
          ok: false,
          reason: 'duplicate',
          message: `A ${existing.provider} profile named ${normalizedName} already exists.`
        }
      }
      const id = existing?.id ?? this.newId()
      const sealed = sealCliVaultBundle(id, input.files)
      if (!sealed.ok) {
        return sealed
      }
      const entry = buildUpsertedCliVaultEntry(
        id,
        normalizedName,
        input,
        existing,
        sealed.value.fileNames,
        this.now()
      )
      const entries = existing
        ? read.value.entries.map((c) => (c.id === id ? entry : c))
        : [...read.value.entries, entry]
      const written = await file.write({
        entries,
        bundles: { ...read.value.bundles, [id]: sealed.value.sealed }
      })
      return written.ok ? { ok: true, entry } : written
    })
  }

  /** Re-seals refreshed OAuth/session files back into an existing profile without altering rules. */
  refreshBundle(
    id: string,
    files: CliVaultBundleFiles,
    expectedBundleRevision?: number
  ): Promise<CliVaultStoreResult<true>> {
    return this.inOrder(async (file) => {
      const read = await file.read()
      if (!read.ok) {
        return read
      }
      const existing = read.value.entries.find((candidate) => candidate.id === id)
      if (!existing) {
        return { ok: false, reason: 'not-found' }
      }
      const currentRevision = existing.bundleRevision ?? existing.updatedAt
      if (expectedBundleRevision !== undefined && currentRevision !== expectedBundleRevision) {
        return {
          ok: false,
          reason: 'stale',
          message: 'Credential bundle was superseded by a newer update.'
        }
      }
      const sealed = sealCliVaultBundle(id, files)
      if (!sealed.ok) {
        return sealed
      }
      const at = this.now()
      const nextRevision = (existing.bundleRevision ?? 0) + 1
      return file.write({
        entries: read.value.entries.map((entry) =>
          entry.id === id
            ? {
                ...entry,
                fileNames: sealed.value.fileNames,
                bundleRevision: nextRevision,
                updatedAt: at
              }
            : entry
        ),
        bundles: { ...read.value.bundles, [id]: sealed.value.sealed }
      })
    })
  }

  update(input: CliVaultUpdateInput): Promise<CliVaultSaveResult> {
    return this.inOrder(async (file) => {
      const nameError = validateCliVaultProfileName(input.name)
      if (nameError) {
        return { ok: false, reason: 'invalid', message: nameError }
      }
      const read = await file.read()
      if (!read.ok) {
        return read
      }
      const current = read.value.entries.find((entry) => entry.id === input.id)
      if (!current) {
        return { ok: false, reason: 'not-found' }
      }
      const normalizedName = input.name.trim()
      if (
        read.value.entries.some(
          (candidate) => candidate.id !== input.id && candidate.name === normalizedName
        )
      ) {
        return {
          ok: false,
          reason: 'duplicate',
          message: `A CLI profile named ${normalizedName} already exists.`
        }
      }
      if (current.provider === 'custom' && input.customConfig !== undefined) {
        const customError = validateCliVaultCustomConfig(input.customConfig)
        if (customError) {
          return { ok: false, reason: 'invalid', message: customError }
        }
      }
      const entry = buildUpdatedCliVaultEntry(current, normalizedName, input, this.now())
      const written = await file.write({
        entries: read.value.entries.map((c) => (c.id === current.id ? entry : c)),
        bundles: read.value.bundles
      })
      return written.ok ? { ok: true, entry } : written
    })
  }

  delete(id: string): Promise<CliVaultStoreResult<true>> {
    return this.inOrder(async (file) => {
      const read = await file.read()
      if (!read.ok) {
        return read
      }
      if (!read.value.entries.some((entry) => entry.id === id)) {
        return { ok: false, reason: 'not-found' }
      }
      const { [id]: _removed, ...bundles } = read.value.bundles
      return file.write({
        entries: read.value.entries.filter((entry) => entry.id !== id),
        bundles
      })
    })
  }

  countUse(id: string, enforceLimit: boolean): Promise<CliVaultUseCount> {
    return this.inOrder(async (file) => {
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
      if (enforceLimit && current.dailyLimit !== null && used >= current.dailyLimit) {
        return { ok: false, reason: 'over-limit', count: used, limit: current.dailyLimit }
      }
      const usage = { day: apiKeyLocalDay(at), count: used + 1 }
      const written = await file.write({
        entries: read.value.entries.map((entry) =>
          entry.id === id ? { ...entry, lastUsedAt: at, usage } : entry
        ),
        bundles: read.value.bundles
      })
      return written.ok ? { ok: true, count: usage.count } : written
    })
  }

  private inOrder<T>(run: (file: CliVaultFileHandle) => Promise<T>): Promise<T> {
    const filePath = this.filePath()
    return inCredentialFileOrder(filePath, () => run(this.openFile(filePath)))
  }
}

let shared: CliVaultStore | null = null
export function cliVaultStore(): CliVaultStore {
  return (shared ??= new CliVaultStore())
}
