import { mkdir, readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import { BotProviderError } from '../../shared/bots/bot-provider-errors'
import type { CredentialProtectionState } from '../../shared/bots/bot-provider-types'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { getSecretStore, hasSecretStore } from '../../shared/secure-storage/secret-store'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'

const SEALED_ENVELOPE_PATTERN = /^sealed:[A-Za-z0-9+/=]+$/

const SealedPayloadSchema = lazyZodSchema(() =>
  z.object({
    providerId: z.string().min(1),
    credentialRef: z.string().min(1),
    executionHostId: z.string().min(1),
    apiKey: z.string().min(1)
  })
)

const CredentialFileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    envelopes: z.record(z.string(), z.string())
  })
)

export function defaultBotProviderStorageRoot(): string {
  return join(homedir(), '.orca')
}

export function botProviderCredentialsFilePath(storageRoot: string): string {
  return join(storageRoot, 'bot-provider-credentials.json')
}

function slotKey(executionHostId: string, credentialRef: string): string {
  return `${executionHostId}::${credentialRef}`
}

function sealingRefusalReason(): string | null {
  if (!hasSecretStore()) {
    return 'System keychain encryption is unavailable; Orca refuses to store provider API keys in plaintext.'
  }
  const store = getSecretStore()
  const sealing = store.describeSealing?.()
  if (sealing?.kind === 'none') {
    return sealing.reason
  }
  if (!store.isEncryptionAvailable()) {
    return (
      store.describeProtectionGap?.() ??
      'System keychain encryption is unavailable; Orca refuses to store provider API keys in plaintext.'
    )
  }
  return null
}

function canSeal(): boolean {
  return sealingRefusalReason() === null
}

export type CredentialLookup = {
  providerId: string
  credentialRef: string
  executionHostId?: string
}

const pendingCredentialWritesByPath = new Map<string, Promise<void>>()

export class BotProviderCredentialStore {
  constructor(private readonly storageRoot: string = defaultBotProviderStorageRoot()) {}

  private filePath(): string {
    return botProviderCredentialsFilePath(this.storageRoot)
  }

  private async readEnvelopes(): Promise<Record<string, string>> {
    let raw: string
    try {
      raw = await readFile(this.filePath(), 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return {}
      }
      throw error
    }
    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch (cause) {
      throw new BotProviderError(
        'credential_storage_unavailable',
        `Provider credential file "${this.filePath()}" is corrupted (invalid JSON) and was left untouched. Repair or remove it before modifying credentials.`,
        { cause }
      )
    }
    const parsed = CredentialFileSchema.safeParse(json)
    if (!parsed.success) {
      throw new BotProviderError(
        'credential_storage_unavailable',
        `Provider credential file "${this.filePath()}" has an invalid schema and was left untouched. Repair or remove it before modifying credentials.`,
        { cause: parsed.error }
      )
    }
    const valid: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed.data.envelopes)) {
      if (!SEALED_ENVELOPE_PATTERN.test(value)) {
        throw new BotProviderError(
          'credential_storage_unavailable',
          `Provider credential file "${this.filePath()}" contains an invalid or unsealed entry and was left untouched. Repair or remove it before modifying credentials.`
        )
      }
      valid[key] = value
    }
    return valid
  }

  private async writeEnvelopes(envelopes: Record<string, string>): Promise<void> {
    const path = this.filePath()
    if (Object.keys(envelopes).length === 0) {
      await rm(path, { force: true })
      return
    }
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFileDurable(
      durableWriteTempPath(path),
      path,
      `${JSON.stringify({ version: 1, envelopes }, null, 2)}\n`,
      0o600
    )
  }

  async describeProtection(lookup: CredentialLookup): Promise<CredentialProtectionState> {
    const executionHostId = lookup.executionHostId ?? LOCAL_EXECUTION_HOST_ID
    const envelopes = await this.readEnvelopes()
    const envelope = envelopes[slotKey(executionHostId, lookup.credentialRef)]
    if (!envelope) {
      return 'missing'
    }
    if (!canSeal()) {
      return 'none'
    }
    if ((await this.read(lookup)) === null) {
      return 'missing'
    }
    const sealing = getSecretStore().describeSealing?.()
    if (sealing) {
      return sealing.kind
    }
    return getSecretStore().isEncryptionAvailable() ? 'os-keychain' : 'none'
  }

  /** Seals an API key using the host's OS keyring/safeStorage; refuses plaintext fallback. */
  async save(input: CredentialLookup & { apiKey: string }): Promise<void> {
    const apiKey = input.apiKey.trim()
    if (!apiKey) {
      throw new BotProviderError('missing_credential', 'API key cannot be empty.', {
        providerId: input.providerId
      })
    }
    const refusalReason = sealingRefusalReason()
    if (refusalReason !== null) {
      throw new BotProviderError('credential_storage_unavailable', refusalReason, {
        providerId: input.providerId,
        secrets: [apiKey]
      })
    }
    const executionHostId = input.executionHostId ?? LOCAL_EXECUTION_HOST_ID
    const payload = JSON.stringify({
      providerId: input.providerId,
      credentialRef: input.credentialRef,
      executionHostId,
      apiKey
    })
    const sealed = `sealed:${getSecretStore().encryptString(payload).toString('base64')}`
    await runKeyedSerializedOperation(pendingCredentialWritesByPath, this.filePath(), async () => {
      const envelopes = await this.readEnvelopes()
      envelopes[slotKey(executionHostId, input.credentialRef)] = sealed
      await this.writeEnvelopes(envelopes)
    })
  }

  async has(lookup: CredentialLookup): Promise<boolean> {
    return (await this.read(lookup)) !== null
  }

  /** Reads and verifies envelope binding against providerId, credentialRef, and executionHostId. */
  async read(lookup: CredentialLookup): Promise<string | null> {
    const executionHostId = lookup.executionHostId ?? LOCAL_EXECUTION_HOST_ID
    const envelopes = await this.readEnvelopes()
    const envelope = envelopes[slotKey(executionHostId, lookup.credentialRef)]
    if (!envelope || !SEALED_ENVELOPE_PATTERN.test(envelope)) {
      return null
    }
    if (!canSeal()) {
      return null
    }
    try {
      const cipher = Buffer.from(envelope.slice('sealed:'.length), 'base64')
      const decrypted = getSecretStore().decryptString(cipher)
      const parsed = SealedPayloadSchema.safeParse(JSON.parse(decrypted))
      if (!parsed.success) {
        return null
      }
      const { providerId, credentialRef, executionHostId: boundHost, apiKey } = parsed.data
      if (
        providerId !== lookup.providerId ||
        credentialRef !== lookup.credentialRef ||
        boundHost !== executionHostId
      ) {
        return null
      }
      return apiKey
    } catch {
      return null
    }
  }

  async delete(input: { credentialRef: string; executionHostId?: string }): Promise<void> {
    const executionHostId = input.executionHostId ?? LOCAL_EXECUTION_HOST_ID
    await runKeyedSerializedOperation(pendingCredentialWritesByPath, this.filePath(), async () => {
      const envelopes = await this.readEnvelopes()
      const key = slotKey(executionHostId, input.credentialRef)
      if (!Object.hasOwn(envelopes, key)) {
        return
      }
      delete envelopes[key]
      await this.writeEnvelopes(envelopes)
    })
  }
}
