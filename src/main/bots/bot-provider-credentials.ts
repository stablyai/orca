import { readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import * as z from 'zod'
import { BotProviderError } from '../../shared/bots/bot-provider-errors'
import type { CredentialProtectionState } from '../../shared/bots/bot-provider-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { getSecretStore, hasSecretStore } from '../../shared/secure-storage/secret-store'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'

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

function canSeal(): boolean {
  return hasSecretStore() && getSecretStore().isEncryptionAvailable()
}

export type CredentialLookup = {
  providerId: string
  credentialRef: string
  executionHostId?: string
}

export class BotProviderCredentialStore {
  constructor(private readonly storageRoot: string = defaultBotProviderStorageRoot()) {}

  private filePath(): string {
    return botProviderCredentialsFilePath(this.storageRoot)
  }

  private readEnvelopes(): Record<string, string> {
    let raw: string
    try {
      raw = readFileSync(this.filePath(), 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return {}
      }
      throw error
    }
    try {
      const parsed = CredentialFileSchema.safeParse(JSON.parse(raw))
      if (!parsed.success) {
        return {}
      }
      const valid: Record<string, string> = {}
      for (const [key, value] of Object.entries(parsed.data.envelopes)) {
        if (SEALED_ENVELOPE_PATTERN.test(value)) {
          valid[key] = value
        }
      }
      return valid
    } catch {
      return {}
    }
  }

  private writeEnvelopes(envelopes: Record<string, string>): void {
    const path = this.filePath()
    if (Object.keys(envelopes).length === 0) {
      rmSync(path, { force: true })
      return
    }
    writeSecureFile(path, `${JSON.stringify({ version: 1, envelopes }, null, 2)}\n`, {
      durable: true
    })
  }

  describeProtection(lookup: CredentialLookup): CredentialProtectionState {
    if (!this.has(lookup)) {
      return 'missing'
    }
    if (!hasSecretStore()) {
      return 'none'
    }
    const sealing = getSecretStore().describeSealing?.()
    if (sealing) {
      return sealing.kind
    }
    return getSecretStore().isEncryptionAvailable() ? 'os-keychain' : 'none'
  }

  /** Seals an API key using the host's OS keyring/safeStorage; refuses plaintext fallback. */
  save(input: CredentialLookup & { apiKey: string }): void {
    const apiKey = input.apiKey.trim()
    if (!apiKey) {
      throw new BotProviderError('missing_credential', 'API key cannot be empty.', {
        providerId: input.providerId
      })
    }
    if (!canSeal()) {
      throw new BotProviderError(
        'credential_storage_unavailable',
        'System keychain encryption is unavailable; Orca refuses to store provider API keys in plaintext.',
        { providerId: input.providerId, secrets: [apiKey] }
      )
    }
    const executionHostId = input.executionHostId ?? LOCAL_EXECUTION_HOST_ID
    const payload = JSON.stringify({
      providerId: input.providerId,
      credentialRef: input.credentialRef,
      executionHostId,
      apiKey
    })
    const sealed = `sealed:${getSecretStore().encryptString(payload).toString('base64')}`
    const envelopes = this.readEnvelopes()
    envelopes[slotKey(executionHostId, input.credentialRef)] = sealed
    this.writeEnvelopes(envelopes)
  }

  has(lookup: CredentialLookup): boolean {
    return this.read(lookup) !== null
  }

  /** Reads and verifies envelope binding against providerId, credentialRef, and executionHostId. */
  read(lookup: CredentialLookup): string | null {
    const executionHostId = lookup.executionHostId ?? LOCAL_EXECUTION_HOST_ID
    const envelopes = this.readEnvelopes()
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

  delete(input: { credentialRef: string; executionHostId?: string }): void {
    const executionHostId = input.executionHostId ?? LOCAL_EXECUTION_HOST_ID
    const envelopes = this.readEnvelopes()
    const key = slotKey(executionHostId, input.credentialRef)
    if (!Object.hasOwn(envelopes, key)) {
      return
    }
    delete envelopes[key]
    this.writeEnvelopes(envelopes)
  }
}
