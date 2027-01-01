import {
  DESKTOP_SECRETS_MEMORY_METHOD,
  DESKTOP_SECRETS_SEAL_METHOD,
  DESKTOP_SECRETS_STATUS_METHOD,
  DESKTOP_SECRETS_UNSEAL_METHOD,
  DesktopSecretsSealResultSchema,
  DesktopSecretsStatusSchema,
  DesktopSecretsUnsealResultSchema,
  type DesktopSecretsStatus
} from '../../shared/backend/desktop-secrets-contract'
import {
  setSecretStore,
  type SecretSealing,
  type SecretStore,
  type SecretStoreFormat
} from '../../shared/secure-storage/secret-store'

export type DesktopSecretsControlCaller = (
  method: string,
  params?: unknown,
  signal?: AbortSignal
) => Promise<unknown>

/**
 * Backend-process SecretStore backed by Electron main's safeStorage over the private control port.
 * Synchronous encrypt/decrypt fail closed; callers hydrate and seal asynchronously.
 */
export class DesktopBackendSecretStore implements SecretStore {
  readonly sessionMemory: NonNullable<SecretStore['sessionMemory']>
  private status: DesktopSecretsStatus
  private statusGeneration = 0
  private appliedStatusGeneration = 0

  constructor(
    private readonly callControl: DesktopSecretsControlCaller,
    initialStatus: DesktopSecretsStatus,
    private readonly signal?: AbortSignal
  ) {
    this.status = initialStatus
    const memory = async (params: unknown, abort?: AbortSignal) => {
      const value = await callControl(DESKTOP_SECRETS_MEMORY_METHOD, params, abort)
      if (value === null || typeof value === 'string') {
        return value
      }
      throw new Error('Invalid desktop session response')
    }
    const mayHold = (key: string) =>
      !this.status.electronSyncAvailable || this.status.sessionKeys?.includes(key)
    this.sessionMemory = {
      read: (key) => (mayHold(key) ? memory({ op: 'read', key }, signal) : undefined),
      write: async (key, value, recent) => {
        await memory({ op: 'publish', key, value, recent }, signal)
      },
      delete: (key) => {
        if (!mayHold(key)) {
          return
        }
        // Cleanup survives cancellation of the operation that prompted it.
        void memory({ op: 'delete', key }).catch(() => {})
      }
    }
  }

  isEncryptionAvailable(format?: SecretStoreFormat): boolean {
    return format === 'electron-sync'
      ? this.status.electronSyncAvailable
      : this.status.encryptionAvailable
  }

  describeProtectionGap(): string | null {
    return this.status.protectionGap
  }

  describeSealing(): SecretSealing {
    return this.status.sealing
  }

  mockKeychain(): boolean {
    return this.status.mockKeychain
  }

  encryptString(_plainText: string): Buffer {
    throw new Error('Desktop backend secrets require async sealing (encryptStringAsync).')
  }

  decryptString(_cipher: Buffer): string {
    throw new Error('Desktop backend secrets require async unsealing (decryptStringAsync).')
  }

  async encryptStringAsync(plainText: string, format?: SecretStoreFormat): Promise<Buffer> {
    if (!this.isEncryptionAvailable(format)) {
      throw new Error('secrets_unavailable: encryption is unavailable')
    }
    const raw = await this.callControl(
      DESKTOP_SECRETS_SEAL_METHOD,
      { plaintext: plainText, format },
      this.signal
    )
    const { ciphertext } = DesktopSecretsSealResultSchema.parse(raw)
    const buffer = Buffer.from(ciphertext, 'base64')
    if (buffer.length === 0) {
      throw new Error('secrets_seal_failed')
    }
    return buffer
  }

  async decryptStringAsync(cipher: Buffer, format?: SecretStoreFormat): Promise<string> {
    if (!this.isEncryptionAvailable(format)) {
      throw new Error('secrets_unavailable: encryption is unavailable')
    }
    if (cipher.length === 0) {
      throw new Error('secrets_unseal_failed')
    }
    const raw = await this.callControl(
      DESKTOP_SECRETS_UNSEAL_METHOD,
      { ciphertext: cipher.toString('base64'), format },
      this.signal
    )
    const { plaintext } = DesktopSecretsUnsealResultSchema.parse(raw)
    return plaintext
  }

  async refreshStatus(
    signal: AbortSignal | undefined = this.signal
  ): Promise<DesktopSecretsStatus> {
    const generation = ++this.statusGeneration
    const next = DesktopSecretsStatusSchema.parse(
      await this.callControl(DESKTOP_SECRETS_STATUS_METHOD, undefined, signal)
    )
    if (generation > this.appliedStatusGeneration) {
      this.appliedStatusGeneration = generation
      this.status = next
    }
    return this.status
  }
}

/** Query main's safeStorage status over the control port and install the backend SecretStore. */
export async function prepareDesktopBackendSecrets(
  callControl: DesktopSecretsControlCaller,
  signal?: AbortSignal
): Promise<DesktopBackendSecretStore> {
  const initialStatus = DesktopSecretsStatusSchema.parse(
    await callControl(DESKTOP_SECRETS_STATUS_METHOD, undefined, signal)
  )
  const store = new DesktopBackendSecretStore(callControl, initialStatus, signal)
  setSecretStore(store)
  return store
}
