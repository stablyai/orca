import { app, safeStorage } from 'electron'
import { guardedSafeStorage, safeStorageWithheldReason } from './safe-storage-availability'
import type {
  AsyncSecretProtectionAdapter,
  SecretSealing,
  SecretStore
} from '../../shared/secure-storage/secret-store'

const darwinAsyncProtection: AsyncSecretProtectionAdapter = {
  async isProtectedAsync(): Promise<boolean> {
    if (safeStorageWithheldReason() !== null) {
      return false
    }
    return await guardedSafeStorage.isStrictAsyncEncryptionAvailable()
  },
  async sealAsync(plainText: string): Promise<Buffer> {
    const sealed = await guardedSafeStorage.encryptStringStrictAsync(plainText)
    if (sealed.length === 0) {
      throw new Error('secrets_seal_failed')
    }
    return sealed
  },
  async unsealAsync(cipher: Buffer): Promise<string> {
    if (cipher.length === 0) {
      throw new Error('secrets_unseal_failed')
    }
    const opened = await guardedSafeStorage.decryptStringStrictAsync(cipher)
    return opened.result
  }
}

/** True when the async safeStorage provider failed (canceled prompt, unavailable encryptor) but a
 *  synchronous retry may still succeed from an already-authorized Keychain key. */
function isSafeStorageAsyncFailure(error: unknown): boolean {
  return error instanceof Error && /safeStorage\.(encrypt|decrypt)StringAsync/i.test(error.message)
}

export class ElectronSecretStore implements SecretStore {
  isEncryptionAvailable(): boolean {
    return guardedSafeStorage.isEncryptionAvailable()
  }

  /** Keychain probes and unseals run off the main thread; the sync probes below stay for
   *  callers that must answer synchronously and accept a blocked main thread. */
  async isAsyncEncryptionAvailable(): Promise<boolean> {
    return guardedSafeStorage.isAsyncEncryptionAvailable()
  }

  encryptString(plainText: string): Buffer {
    return guardedSafeStorage.encryptString(plainText)
  }

  async encryptStringAsync(plainText: string): Promise<Buffer> {
    try {
      return await guardedSafeStorage.encryptStringAsync(plainText)
    } catch (error) {
      // The async Keychain provider can be canceled (e.g. a dismissed prompt, #55433) even when
      // the synchronous path still resolves from an already-authorized key. Fall back rather than
      // fail the seal; the sync call blocks the main thread only on this retry path.
      if (isSafeStorageAsyncFailure(error)) {
        return guardedSafeStorage.encryptString(plainText)
      }
      throw error
    }
  }

  decryptString(cipher: Buffer): string {
    return guardedSafeStorage.decryptString(cipher)
  }

  async decryptStringAsync(cipher: Buffer): Promise<string> {
    try {
      const opened = await guardedSafeStorage.decryptStringAsync(cipher)
      return opened.result
    } catch (error) {
      if (isSafeStorageAsyncFailure(error)) {
        return guardedSafeStorage.decryptString(cipher)
      }
      throw error
    }
  }

  describeProtectionGap(): string | null {
    return assessSecretProtection().gap
  }

  mockKeychain(): boolean {
    // Chromium's own switch table: every form it accepts (-, --, =value) is the one its keychain reads.
    return app.commandLine.hasSwitch('use-mock-keychain')
  }

  describeSealing(): SecretSealing {
    const gap = this.describeProtectionGap()
    // Withheld, unavailable and basic_text all leave secrets readable without the OS keychain.
    return gap === null ? { kind: 'os-keychain' } : { kind: 'none', reason: gap }
  }

  get asyncProtection(): AsyncSecretProtectionAdapter | undefined {
    return process.platform === 'darwin' ? darwinAsyncProtection : undefined
  }
}

/** `os`: sealed by the OS keyring; `obfuscated`: Linux basic_text built-in key; `unavailable`: no sealing. */
export type SecretProtectionLevel = 'os' | 'obfuscated' | 'unavailable'

export type SecretProtectionAssessment = {
  level: SecretProtectionLevel
  /** Null when protected; otherwise a user-facing remediation message. */
  gap: string | null
}

export function assessSecretProtection(): SecretProtectionAssessment {
  const withheld = safeStorageWithheldReason()
  if (withheld !== null) {
    return {
      level: 'unavailable',
      gap: `The OS keychain is unavailable for this run (${withheld}), so secrets are stored unencrypted. Start orca serve from a logged-in desktop session, or unlock the login keychain, to seal them.`
    }
  }
  // Availability probes the keyring; backend reads below do not.
  if (!safeStorage.isEncryptionAvailable()) {
    // Remediation differs by platform.
    if (process.platform !== 'linux') {
      return {
        level: 'unavailable',
        gap: 'The OS keychain is unavailable, so secrets are stored unencrypted.'
      }
    }
    return {
      level: 'unavailable',
      gap:
        readLinuxBackend() === 'basic_text'
          ? // Chromium may leave an installed secret service unselected on unrecognized tiling desktops.
            `Orca could not tell which keyring service this desktop uses${describeDesktop()}, so secrets are stored unencrypted — even if a secret service is already running. Start Orca with --password-store=gnome-libsecret (or --password-store=kwallet6 on KDE) to name one.`
          : 'The OS keyring is unavailable, so secrets are stored unencrypted. Install and unlock gnome-keyring or kwallet to seal them.'
    }
  }
  // basic_text uses a built-in password: report the gap without stranding credentials by disabling sealing.
  return readLinuxBackend() === 'basic_text'
    ? {
        level: 'obfuscated',
        gap: 'Secrets are obfuscated with a built-in key, not protected by the OS keyring. Install and unlock gnome-keyring or kwallet, then restart Orca, to seal them properly.'
      }
    : { level: 'os', gap: null }
}

function describeDesktop(): string {
  const desktop = process.env.XDG_CURRENT_DESKTOP?.trim()
  return desktop ? ` (XDG_CURRENT_DESKTOP=${desktop})` : ''
}

// Electron omits getSelectedStorageBackend at runtime outside Linux despite its type declaration.
function readLinuxBackend(): string | null {
  if (process.platform !== 'linux') {
    return null
  }
  const probe = (safeStorage as Partial<typeof safeStorage>).getSelectedStorageBackend
  if (typeof probe !== 'function') {
    return null
  }
  try {
    return probe.call(safeStorage)
  } catch {
    return null
  }
}
