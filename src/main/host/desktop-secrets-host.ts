import { app } from 'electron'
import {
  DesktopSecretsSealParamsSchema,
  DesktopSecretsUnsealParamsSchema,
  type DesktopSecretsSealResult,
  type DesktopSecretsStatus,
  type DesktopSecretsUnsealResult
} from '#shared/backend/desktop-secrets-contract'
import { assessSecretProtection, type SecretProtectionAssessment } from './electron-secret-store'
import { guardedSafeStorage, SafeStorageWithheldError } from './safe-storage-availability'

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

function findUnavailableError(error: unknown): Error | null {
  const seen = new Set<Error>()
  let current: unknown = error
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current)
    if (
      current instanceof SafeStorageWithheldError ||
      current.message.startsWith('secrets_unavailable:')
    ) {
      return current
    }
    current = current.cause
  }
  return null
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
        const unavailable = findUnavailableError(error)
        if (unavailable) {
          throw unavailable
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
          return { plaintext: guardedSafeStorage.decryptString(cipher), shouldReEncrypt: false }
        }
        const opened = await deps.decryptStringAsync(cipher)
        return {
          plaintext: opened.result,
          shouldReEncrypt: Boolean(opened.shouldReEncrypt)
        }
      } catch (error) {
        const unavailable = findUnavailableError(error)
        if (unavailable) {
          throw unavailable
        }
        throw new Error('secrets_unseal_failed')
      }
    }
  }
}
