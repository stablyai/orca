import { getSecretStore } from '../../shared/secure-storage/secret-store'
import {
  isOsBackedCredentialProtectionRequired,
  isTrustedOsBackedSealing
} from '../../shared/secure-storage/credential-protection-requirement'
import {
  ProtectedSecretAsyncCache,
  type ProtectedSecretCiphertext,
  type ProtectedSecretPlaintext
} from './protected-secret-async-cache'

export type { ProtectedSecretCiphertext, ProtectedSecretPlaintext }

export const PROTECTED_SECRET_SLOT = {
  opencodeSessionCookie: 'settings.opencodeSessionCookie',
  httpProxyUrl: 'settings.httpProxyUrl',
  browserKagiSessionLink: 'ui.browserKagiSessionLink'
} as const

export function sshPtyOwnerLeaseSecretSlot(targetId: string): string {
  return `sshPtyConsumerRecoveries.ownerLease:${targetId}`
}

export type ProtectedSecretDecryption = {
  plaintext: string
  status: 'decrypted' | 'failed' | 'unavailable'
}

export type ProtectedSecretRetentionUpdate = {
  slot: string
  blob: string | null
  epoch: symbol
  /** Plaintext the blob seals; recorded as the pairing only when retention commits. */
  plaintext?: string
}

export type LegacyPlaintextValidator = (value: string) => boolean

type ProtectedSecretEncryption = {
  blob: string
  degraded: boolean
  hashValue?: string
  retentionUpdate?: ProtectedSecretRetentionUpdate
}

// Preserve prior ciphertext or omit a new secret so unrelated state can still save safely.
export class ProtectedSecretPersistence {
  private readonly retainedBlobs = new Map<string, string>()
  // Plaintext each retained blob is known to seal, learned at decrypt/seal time.
  private readonly retainedPlaintexts = new Map<string, string>()
  private readonly sealedSlots = new Set<string>()
  private readonly pendingEncryption = new Set<string>()
  private readonly retentionEpochs = new Map<string, symbol>()
  private readonly asyncCache = new ProtectedSecretAsyncCache()

  hasPendingEncryption(): boolean {
    return this.pendingEncryption.size > 0
  }

  hasPendingEncryptionFor(slot: string): boolean {
    return this.pendingEncryption.has(slot)
  }

  /** The cookie slot must never be (re-)sealed weakly while OS-backed protection is required. */
  private weakSealingRefused(slot: string): boolean {
    return (
      slot === PROTECTED_SECRET_SLOT.opencodeSessionCookie &&
      isOsBackedCredentialProtectionRequired() &&
      !isTrustedOsBackedSealing()
    )
  }

  removeRetainedBlob(slot: string): void {
    // A cleared or replaced secret drops its seals and unseals, so late async work cannot publish stale values.
    this.asyncCache.clearSlot(slot)
    this.retentionEpochs.delete(slot)
    this.retainedBlobs.delete(slot)
    this.retainedPlaintexts.delete(slot)
    this.sealedSlots.delete(slot)
    this.pendingEncryption.delete(slot)
  }

  /** Parks ciphertext without allowing an earlier pending write to replace it. */
  retainSealed(slot: string, blob: string): void {
    this.removeRetainedBlob(slot)
    this.retainedBlobs.set(slot, blob)
    this.sealedSlots.add(slot)
  }

  sealedBlob(slot: string): string | null {
    return this.sealedSlots.has(slot) ? (this.retainedBlobs.get(slot) ?? null) : null
  }

  isSealed(slot: string, value: string): boolean {
    return this.sealedSlots.has(slot) && this.retainedBlobs.get(slot) === value
  }

  /** Plaintext the retained blob already seals, when known without unsealing. */
  retainedPlaintext(slot: string): string | undefined {
    return this.retainedBlobs.has(slot) ? this.retainedPlaintexts.get(slot) : undefined
  }

  commitRetentionUpdates(updates: readonly ProtectedSecretRetentionUpdate[]): void {
    for (const update of updates) {
      // A delayed save must not overwrite a newer secret decision.
      if (this.retentionEpochs.get(update.slot) !== update.epoch) {
        continue
      }
      this.retentionEpochs.delete(update.slot)
      this.pendingEncryption.delete(update.slot)
      if (update.blob === null) {
        this.removeRetainedBlob(update.slot)
      } else {
        this.retainedBlobs.set(update.slot, update.blob)
        if (update.plaintext !== undefined) {
          this.retainedPlaintexts.set(update.slot, update.plaintext)
        }
        this.sealedSlots.delete(update.slot)
      }
    }
  }

  encrypt(slot: string, plaintext: string): ProtectedSecretEncryption {
    this.retentionEpochs.delete(slot)
    const retained = this.retainedBlobs.get(slot) ?? ''
    if (!plaintext && !retained) {
      return {
        blob: '',
        degraded: false,
        ...(this.pendingEncryption.has(slot)
          ? { retentionUpdate: this.prepareRetentionUpdate(slot, null) }
          : {})
      }
    }
    if (plaintext && this.weakSealingRefused(slot)) {
      // Preserve the existing ciphertext for the unchanged cookie; a new value is
      // neither weakly sealed nor dropped silently — it stays pending for a retry.
      if (
        retained &&
        (this.retainedPlaintexts.get(slot) === plaintext || this.isSealed(slot, plaintext))
      ) {
        // Writing back the retained plaintext (Cancel restoring the live cookie)
        // supersedes any pending replacement: nothing new needs sealing.
        this.pendingEncryption.delete(slot)
        return { blob: retained, degraded: true, hashValue: retained }
      }
      this.pendingEncryption.add(slot)
      return { blob: retained, degraded: true }
    }
    if (!this.encryptionAvailable()) {
      if (plaintext && retained && this.retainedPlaintexts.get(slot) === plaintext) {
        // Same restore as above while sealing is merely unavailable: the retained
        // blob already seals this value, so no replacement stays pending.
        this.pendingEncryption.delete(slot)
        return { blob: retained, degraded: true, hashValue: retained }
      }
      if (!this.isSealed(slot, plaintext) && (plaintext || !this.sealedSlots.has(slot))) {
        this.pendingEncryption.add(slot)
      }
      return {
        blob: retained,
        degraded: true,
        ...(!plaintext && retained ? { hashValue: retained } : {})
      }
    }
    if (this.isSealed(slot, plaintext) || (!plaintext && this.sealedSlots.has(slot))) {
      return { blob: retained, degraded: false, hashValue: retained }
    }
    if (!plaintext) {
      return {
        blob: '',
        degraded: false,
        retentionUpdate: this.prepareRetentionUpdate(slot, null)
      }
    }
    try {
      if (this.asyncCache.takeFailedSeal(slot, plaintext)) {
        throw new Error('sealing this value already failed during this save')
      }
      const blob =
        this.asyncCache.readySealFor(slot, plaintext) ??
        getSecretStore().encryptString(plaintext).toString('base64')
      return {
        blob,
        degraded: false,
        retentionUpdate: this.prepareRetentionUpdate(slot, blob, plaintext)
      }
    } catch (err) {
      this.pendingEncryption.add(slot)
      console.error('[persistence] Encryption failed; retaining the prior protected value:', err)
      return { blob: retained, degraded: true }
    }
  }

  decrypt(slot: string, ciphertext: string, isLegacyPlaintext?: LegacyPlaintextValidator): string {
    return this.decryptWithStatus(slot, ciphertext, isLegacyPlaintext).plaintext
  }

  decryptWithStatus(
    slot: string,
    ciphertext: string,
    isLegacyPlaintext?: LegacyPlaintextValidator
  ): ProtectedSecretDecryption {
    this.retentionEpochs.delete(slot)
    if (!ciphertext) {
      this.removeRetainedBlob(slot)
      return { plaintext: '', status: 'decrypted' }
    }
    this.retainedBlobs.set(slot, ciphertext)
    if (!this.encryptionAvailable()) {
      this.sealedSlots.add(slot)
      return { plaintext: '', status: 'unavailable' }
    }
    const failed = this.asyncCache.takeFailedUnseal(slot, ciphertext)
    if (failed === 'unavailable') {
      this.sealedSlots.add(slot)
      return { plaintext: '', status: 'unavailable' }
    }
    if (failed === 'failed') {
      return this.handleDecryptionFailure(slot, ciphertext, isLegacyPlaintext)
    }
    const ready = this.asyncCache.takeReadyUnseal(slot, ciphertext)
    if (ready !== null) {
      this.retainedPlaintexts.set(slot, ready)
      this.sealedSlots.delete(slot)
      return { plaintext: ready, status: 'decrypted' }
    }
    try {
      const decrypted = {
        plaintext: getSecretStore().decryptString(Buffer.from(ciphertext, 'base64')),
        status: 'decrypted' as const
      }
      this.retainedPlaintexts.set(slot, decrypted.plaintext)
      this.sealedSlots.delete(slot)
      return decrypted
    } catch {
      return this.handleDecryptionFailure(slot, ciphertext, isLegacyPlaintext)
    }
  }

  /** Unseals protected values ahead of a synchronous load or migration; null when none needed. */
  unsealAhead(
    values: readonly ProtectedSecretCiphertext[],
    options?: { concurrency?: number }
  ): Promise<void> | null {
    if (!this.encryptionAvailable()) {
      return null
    }
    return this.asyncCache.unsealAhead(values, options?.concurrency)
  }

  /** Seals values a save is about to write before capture; null when every value is already sealed. */
  sealAhead(
    values: readonly ProtectedSecretPlaintext[],
    options?: { concurrency?: number }
  ): Promise<void> | null {
    return this.asyncCache.sealAhead(
      values,
      (slot, plaintext) =>
        !this.isSealed(slot, plaintext) &&
        this.encryptionAvailable() &&
        !this.weakSealingRefused(slot),
      options?.concurrency
    )
  }

  /** Ends a save's failures, so the next save or export tries a failed value again. */
  forgetFailedSeals(): void {
    this.asyncCache.forgetFailedSeals()
  }

  private handleDecryptionFailure(
    slot: string,
    ciphertext: string,
    isLegacyPlaintext?: LegacyPlaintextValidator
  ): ProtectedSecretDecryption {
    if (isLegacyPlaintext?.(ciphertext)) {
      this.retainedPlaintexts.set(slot, ciphertext)
      this.sealedSlots.delete(slot)
      console.warn('[persistence] secret decryption failed; accepting legacy plaintext.')
      return { plaintext: ciphertext, status: 'failed' }
    }
    this.sealedSlots.add(slot)
    console.warn(
      '[persistence] secret decryption failed; retaining the protected value without exposing it.'
    )
    return { plaintext: '', status: 'failed' }
  }

  private prepareRetentionUpdate(
    slot: string,
    blob: string | null,
    plaintext?: string
  ): ProtectedSecretRetentionUpdate {
    const epoch = Symbol()
    this.retentionEpochs.set(slot, epoch)
    return { slot, blob, epoch, ...(plaintext !== undefined ? { plaintext } : {}) }
  }

  private encryptionAvailable(): boolean {
    // Missing store installation is a startup bug; only backend keyring failures may degrade softly.
    const store = getSecretStore()
    try {
      return store.isEncryptionAvailable()
    } catch (err) {
      console.warn('[persistence] secret store availability check failed:', err)
      return false
    }
  }
}
