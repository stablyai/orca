import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import { join } from 'node:path'
import type {
  CliVaultEntry,
  CliVaultSaveResult,
  CliVaultStatus,
  CliVaultStoreResult,
  CliVaultUpdateInput,
  CliVaultUpsertBundleInput
} from '../../shared/cli-vault/cli-vault-types'
import { getBrowserPasswordVaultProfileDirectory } from '../browser-passwords/browser-password-vault-directory'
import { inCredentialFileOrder } from '../credentials/credential-file-io'
import {
  buildUpdatedCliVaultEntry,
  buildUpsertedCliVaultEntry,
  isSameResyncSourceConfig,
  prepareAdmittedCliUse,
  sealCliVaultBundle,
  unsealCliVaultBundle,
  validateCliVaultMutationBase,
  type CliVaultAdmitResult
} from './cli-vault-bundle-seal'
import {
  cliVaultFailureMessage,
  cliVaultFile,
  type CliVaultBundleFiles,
  type CliVaultFileHandle
} from './cli-vault-file'

export const CLI_VAULT_DIRECTORY = 'cli-vault'
export const CLI_VAULT_FILE = 'cli-vault.json'

export type { CliVaultAdmitResult, CliVaultUpsertBundleInput }

export function cliVaultDirectory(): string {
  const dir = getBrowserPasswordVaultProfileDirectory() ?? app.getPath('userData')
  return join(dir, CLI_VAULT_DIRECTORY)
}

export class CliVaultStore {
  constructor(
    private readonly filePath: () => string = () => join(cliVaultDirectory(), CLI_VAULT_FILE),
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
    const unsealed = unsealCliVaultBundle(id, sealedFiles)
    if (!unsealed.ok) {
      return unsealed
    }
    return {
      ok: true,
      value: {
        entry,
        files: unsealed.value,
        bundleRevision: entry.bundleRevision ?? entry.updatedAt
      }
    }
  }

  upsertBundle(input: CliVaultUpsertBundleInput): Promise<CliVaultSaveResult> {
    return this.inOrder(async (file) => {
      const checked = validateCliVaultMutationBase({
        name: input.name,
        scope: input.scope,
        customConfig: input.customConfig,
        validateCustom: input.provider === 'custom'
      })
      if (!checked.ok) {
        return checked
      }
      const read = await file.read()
      if (!read.ok) {
        return read
      }
      const { normalizedName, scope } = checked.value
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
        this.now(),
        scope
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
  async refreshBundle(
    id: string,
    files: CliVaultBundleFiles,
    expectedBundleRevision?: number
  ): Promise<CliVaultStoreResult<true>> {
    const saved = await this.replaceBundleById(id, files, (existing) => {
      const currentRevision = existing.bundleRevision ?? existing.updatedAt
      if (expectedBundleRevision !== undefined && currentRevision !== expectedBundleRevision) {
        return {
          ok: false,
          reason: 'stale',
          message: 'Credential bundle was superseded by a newer update.'
        }
      }
      return { ok: true, entry: existing }
    })
    return saved.ok ? { ok: true, value: true } : saved
  }

  /** Commits resynced credentials against an existing ID, preserving current policy fields. */
  resyncBundle(input: {
    id: string
    expectedProvider: CliVaultEntry['provider']
    expectedCustomConfig?: CliVaultEntry['customConfig']
    files: CliVaultBundleFiles
    sourceKind?: 'file' | 'directory'
  }): Promise<CliVaultSaveResult> {
    return this.replaceBundleById(input.id, input.files, (existing) => {
      if (!isSameResyncSourceConfig(existing, input.expectedProvider, input.expectedCustomConfig)) {
        return {
          ok: false,
          reason: 'stale',
          message: 'Profile configuration changed during resync. Please retry.'
        }
      }
      const customConfig =
        existing.provider === 'custom' && existing.customConfig && input.sourceKind
          ? { ...existing.customConfig, sourceKind: input.sourceKind }
          : existing.customConfig
      return { ok: true, entry: customConfig ? { ...existing, customConfig } : existing }
    })
  }

  private replaceBundleById(
    id: string,
    files: CliVaultBundleFiles,
    prepare: (existing: CliVaultEntry) => CliVaultSaveResult
  ): Promise<CliVaultSaveResult> {
    return this.inOrder(async (file) => {
      const read = await file.read()
      if (!read.ok) {
        return read
      }
      const existing = read.value.entries.find((candidate) => candidate.id === id)
      if (!existing) {
        return { ok: false, reason: 'not-found' }
      }
      const prepared = prepare(existing)
      if (!prepared.ok) {
        return prepared
      }
      const sealed = sealCliVaultBundle(existing.id, files)
      if (!sealed.ok) {
        return sealed
      }
      const entry: CliVaultEntry = {
        ...prepared.entry,
        fileNames: sealed.value.fileNames,
        bundleRevision: (existing.bundleRevision ?? 0) + 1,
        updatedAt: this.now()
      }
      const written = await file.write({
        entries: read.value.entries.map((c) => (c.id === existing.id ? entry : c)),
        bundles: { ...read.value.bundles, [existing.id]: sealed.value.sealed }
      })
      return written.ok ? { ok: true, entry } : written
    })
  }

  update(input: CliVaultUpdateInput): Promise<CliVaultSaveResult> {
    return this.inOrder(async (file) => {
      const read = await file.read()
      if (!read.ok) {
        return read
      }
      const current = read.value.entries.find((entry) => entry.id === input.id)
      if (!current) {
        return { ok: false, reason: 'not-found' }
      }
      const checked = validateCliVaultMutationBase({
        name: input.name,
        scope: input.scope,
        customConfig: input.customConfig,
        validateCustom: current.provider === 'custom' && input.customConfig !== undefined
      })
      if (!checked.ok) {
        return checked
      }
      const { normalizedName, scope } = checked.value
      if (read.value.entries.some((c) => c.id !== input.id && c.name === normalizedName)) {
        return {
          ok: false,
          reason: 'duplicate',
          message: `A CLI profile named ${normalizedName} already exists.`
        }
      }
      const entry = buildUpdatedCliVaultEntry(current, normalizedName, input, this.now(), scope)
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
      return file.write({ entries: read.value.entries.filter((e) => e.id !== id), bundles })
    })
  }

  /** Atomically verifies approved policy/revision, charges usage, and unseals the bundle. */
  admitAndCountUse(
    approvedEntry: CliVaultEntry,
    enforceLimit: boolean,
    isSamePolicy: (before: CliVaultEntry, after: CliVaultEntry) => boolean
  ): Promise<CliVaultAdmitResult> {
    return this.inOrder(async (file) => {
      const read = await file.read()
      if (!read.ok) {
        return read
      }
      const prepared = prepareAdmittedCliUse(
        read.value.entries,
        read.value.bundles,
        approvedEntry,
        enforceLimit,
        isSamePolicy,
        this.now()
      )
      if (!prepared.ok) {
        return prepared
      }
      const written = await file.write({
        entries: prepared.nextEntries,
        bundles: read.value.bundles
      })
      return written.ok ? { ok: true, value: prepared.payload } : written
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
