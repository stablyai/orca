import { app } from 'electron'
import {
  DesktopSecretsSealParamsSchema,
  DesktopSecretsUnsealParamsSchema,
  type DesktopSecretsSealResult,
  type DesktopSecretsStatus,
  type DesktopSecretsUnsealResult
} from '../../shared/backend/desktop-secrets-contract'
import { assessSecretProtection, type SecretProtectionAssessment } from './electron-secret-store'
import { guardedSafeStorage, SafeStorageWithheldError } from './safe-storage-availability'
import { decryptOrOpenLegacy } from '../credentials/legacy-orca-safe-storage'

export type DesktopSecretsHostDeps = {
  isAsyncEncryptionAvailable: () => Promise<boolean>
  encryptStringAsync: (plainText: string) => Promise<Buffer>
  decryptStringAsync: (cipher: Buffer) => Promise<{ result: string; shouldReEncrypt: boolean }>
  assessSecretProtection: () => SecretProtectionAssessment
  isMockKeychain: () => boolean
}

export type DesktopSecretsHost = {
  status: () => Promise<DesktopSecretsStatus>
  seal: (params: unknown) => Promise<DesktopSecretsSealResult>
  unseal: (params: unknown) => Promise<DesktopSecretsUnsealResult>
}

const DEFAULT_DEPS: DesktopSecretsHostDeps = {
  isAsyncEncryptionAvailable: () => guardedSafeStorage.isAsyncEncryptionAvailable(),
  encryptStringAsync: (plainText) => guardedSafeStorage.encryptStringAsync(plainText),
  decryptStringAsync: (cipher) => guardedSafeStorage.decryptStringAsync(cipher),
  assessSecretProtection: () => assessSecretProtection(),
  isMockKeychain: () => app.commandLine.hasSwitch('use-mock-keychain')
}

function decodeBase64Ciphertext(ciphertext: string): Buffer {
  if (
    ciphertext.length === 0 ||
    ciphertext.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(ciphertext)
  ) {
    throw new Error('secrets_unseal_failed')
  }
  const buffer = Buffer.from(ciphertext, 'base64')
  if (buffer.length === 0) {
    throw new Error('secrets_unseal_failed')
  }
  return buffer
}

function isUnavailableError(error: unknown): error is Error {
  return (
    error instanceof SafeStorageWithheldError ||
    (error instanceof Error && error.message.startsWith('secrets_unavailable:'))
  )
}

/** Main-process secrets host served only over the private backend control port; fails closed and never rewrites ciphertext. */
export function createDesktopSecretsHost(
  deps: DesktopSecretsHostDeps = DEFAULT_DEPS
): DesktopSecretsHost {
  return {
    async status(): Promise<DesktopSecretsStatus> {
      const encryptionAvailable = await deps.isAsyncEncryptionAvailable()
      const assessment = deps.assessSecretProtection()
      const electronSyncAvailable = assessment.level !== 'unavailable'
      const mockKeychain = deps.isMockKeychain()
      if (!encryptionAvailable) {
        const gap =
          assessment.gap ?? 'The OS keychain is unavailable, so secrets are stored unencrypted.'
        return {
          encryptionAvailable: false,
          electronSyncAvailable,
          protectionGap: gap,
          sealing: { kind: 'none', reason: gap },
          mockKeychain
        }
      }
      const gap = assessment.gap
      return {
        encryptionAvailable: true,
        electronSyncAvailable,
        protectionGap: gap,
        sealing: gap === null ? { kind: 'os-keychain' } : { kind: 'none', reason: gap },
        mockKeychain
      }
    },

    async seal(params: unknown): Promise<DesktopSecretsSealResult> {
      const { plaintext, format } = DesktopSecretsSealParamsSchema.parse(params)
      const electronSync = format === 'electron-sync'
      if (
        !(electronSync
          ? guardedSafeStorage.isEncryptionAvailable()
          : await deps.isAsyncEncryptionAvailable())
      ) {
        throw new Error('secrets_unavailable: encryption is unavailable')
      }
      try {
        const sealed = electronSync
          ? guardedSafeStorage.encryptString(plaintext)
          : await deps.encryptStringAsync(plaintext)
        if (sealed.length === 0) {
          throw new Error('secrets_seal_failed')
        }
        return { ciphertext: sealed.toString('base64') }
      } catch (error) {
        if (isUnavailableError(error)) {
          throw error
        }
        throw new Error('secrets_seal_failed')
      }
    },

    async unseal(params: unknown): Promise<DesktopSecretsUnsealResult> {
      const { ciphertext, format } = DesktopSecretsUnsealParamsSchema.parse(params)
      const electronSync = format === 'electron-sync'
      if (
        !(electronSync
          ? guardedSafeStorage.isEncryptionAvailable()
          : await deps.isAsyncEncryptionAvailable())
      ) {
        throw new Error('secrets_unavailable: encryption is unavailable')
      }
      const cipher = decodeBase64Ciphertext(ciphertext)
      try {
        if (electronSync) {
          const opened = await decryptOrOpenLegacy(cipher, () =>
            guardedSafeStorage.decryptString(cipher)
          )
          return { plaintext: opened.plaintext, shouldReEncrypt: opened.legacy }
        }
        let reEncrypt = false
        const opened = await decryptOrOpenLegacy(cipher, async () => {
          const current = await deps.decryptStringAsync(cipher)
          reEncrypt = Boolean(current.shouldReEncrypt)
          return current.result
        })
        // Sealed before the Quibo rename: the caller re-seals it under the current key.
        return { plaintext: opened.plaintext, shouldReEncrypt: reEncrypt || opened.legacy }
      } catch (error) {
        if (isUnavailableError(error)) {
          throw error
        }
        throw new Error('secrets_unseal_failed')
      }
    }
  }
}
