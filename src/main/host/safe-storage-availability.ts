import { safeStorage } from 'electron'

let withheldReason: string | null = null

/** Withhold synchronous safeStorage calls after a probe finds an unreachable keychain, avoiding headless prompt hangs. */
export function withholdSafeStorage(reason: string): void {
  withheldReason ??= reason
}

export function safeStorageWithheldReason(): string | null {
  return withheldReason
}

export class SafeStorageWithheldError extends Error {
  constructor(reason: string) {
    super(`secrets_unavailable: ${reason}`)
    this.name = 'SafeStorageWithheldError'
  }
}

const ROUND_TRIP_PROBE = 'orca-safe-storage-probe'
let asyncRoundTripVerified = false

// Why: Electron reports async encryption available even when the OS refused the key (electron#55433).
async function isAsyncRoundTripWorking(): Promise<boolean> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    return false
  }
  if (!asyncRoundTripVerified) {
    try {
      const sealed = await safeStorage.encryptStringAsync(ROUND_TRIP_PROBE)
      const opened = await safeStorage.decryptStringAsync(sealed)
      asyncRoundTripVerified = opened.result === ROUND_TRIP_PROBE
    } catch {
      return false
    }
  }
  return asyncRoundTripVerified
}

/** `safeStorage` behind the run-wide withhold; use this, never `electron.safeStorage`. */
export const guardedSafeStorage = {
  isEncryptionAvailable(): boolean {
    return withheldReason === null && safeStorage.isEncryptionAvailable()
  },
  async isAsyncEncryptionAvailable(): Promise<boolean> {
    if (withheldReason !== null) {
      return false
    }
    return typeof safeStorage.isAsyncEncryptionAvailable === 'function'
      ? await isAsyncRoundTripWorking()
      : safeStorage.isEncryptionAvailable()
  },
  encryptString(plainText: string): Buffer {
    if (withheldReason !== null) {
      throw new SafeStorageWithheldError(withheldReason)
    }
    return safeStorage.encryptString(plainText)
  },
  async encryptStringAsync(plainText: string): Promise<Buffer> {
    if (withheldReason !== null) {
      throw new SafeStorageWithheldError(withheldReason)
    }
    return typeof safeStorage.encryptStringAsync === 'function'
      ? await safeStorage.encryptStringAsync(plainText)
      : safeStorage.encryptString(plainText)
  },
  decryptString(cipher: Buffer): string {
    if (withheldReason !== null) {
      throw new SafeStorageWithheldError(withheldReason)
    }
    return safeStorage.decryptString(cipher)
  },
  async decryptStringAsync(cipher: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }> {
    if (withheldReason !== null) {
      throw new SafeStorageWithheldError(withheldReason)
    }
    if (typeof safeStorage.decryptStringAsync === 'function') {
      return await safeStorage.decryptStringAsync(cipher)
    }
    return { result: safeStorage.decryptString(cipher), shouldReEncrypt: false }
  },
  async isStrictAsyncEncryptionAvailable(): Promise<boolean> {
    if (
      withheldReason !== null ||
      typeof safeStorage.isAsyncEncryptionAvailable !== 'function' ||
      typeof safeStorage.encryptStringAsync !== 'function' ||
      typeof safeStorage.decryptStringAsync !== 'function'
    ) {
      return false
    }
    return await isAsyncRoundTripWorking()
  },
  async encryptStringStrictAsync(plainText: string): Promise<Buffer> {
    if (withheldReason !== null) {
      throw new SafeStorageWithheldError(withheldReason)
    }
    if (typeof safeStorage.encryptStringAsync !== 'function') {
      throw new Error('secrets_unavailable: async encryption is unavailable')
    }
    return await safeStorage.encryptStringAsync(plainText)
  },
  async decryptStringStrictAsync(
    cipher: Buffer
  ): Promise<{ result: string; shouldReEncrypt: boolean }> {
    if (withheldReason !== null) {
      throw new SafeStorageWithheldError(withheldReason)
    }
    if (typeof safeStorage.decryptStringAsync !== 'function') {
      throw new Error('secrets_unavailable: async decryption is unavailable')
    }
    return await safeStorage.decryptStringAsync(cipher)
  }
}
