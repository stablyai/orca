import { createHash } from 'node:crypto'
import type { ProtectedSecretPersistence } from '../../../credentials/protected-secret-persistence'

// Only migration reads the former encrypted settings slot.
export const LEGACY_OPENCODE_GO_API_KEY_SLOT = 'settings.opencodeGoApiKey'

type LegacyOpenCodeGoApiKeySecrets = Pick<
  ProtectedSecretPersistence,
  'decryptWithStatus' | 'removeRetainedBlob' | 'retainSealed' | 'sealedBlob'
> &
  Partial<Pick<ProtectedSecretPersistence, 'unsealAhead'>>

export type OpenCodeGoApiKeyTarget = {
  has: () => boolean | Promise<boolean>
  read: () => string | null | Promise<string | null>
  save: (key: string) => void | Promise<void>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Legacy storage accepted plaintext key-shaped values after decryption failure.
export function isLegacyPlaintextOpenCodeGoApiKey(value: string): boolean {
  return /^(?:oc_)?sk[-_][A-Za-z0-9._-]+$/.test(value.trim())
}

/** Retain ciphertext outside settings until migration can move the key into main-owned storage. */
export function retainLegacyOpenCodeGoApiKey(
  settings: unknown,
  secrets: Pick<ProtectedSecretPersistence, 'encrypt' | 'retainSealed'>
): void {
  if (!isRecord(settings) || !('opencodeGoApiKey' in settings)) {
    return
  }
  const sealed = settings.opencodeGoApiKey
  // Settings reach renderers and remote clients; never expose the retained key there.
  delete settings.opencodeGoApiKey
  if (typeof sealed !== 'string' || !sealed) {
    return
  }
  if (!isLegacyPlaintextOpenCodeGoApiKey(sealed)) {
    secrets.retainSealed(LEGACY_OPENCODE_GO_API_KEY_SLOT, sealed)
    return
  }
  // Headless-only profiles may never migrate; seal their legacy plaintext now.
  const encrypted = secrets.encrypt(LEGACY_OPENCODE_GO_API_KEY_SLOT, sealed)
  const parked = encrypted.degraded ? sealed : encrypted.blob
  secrets.retainSealed(LEGACY_OPENCODE_GO_API_KEY_SLOT, parked)
  // Sealing changes the hash of the same losing key.
  if (settings.legacyOpencodeGoApiKeySupersededHash === hashParkedValue(sealed)) {
    settings.legacyOpencodeGoApiKeySupersededHash = hashParkedValue(parked)
  }
}

function hashParkedValue(parked: string): string {
  return createHash('sha256').update(parked).digest('hex')
}

/** Identifies the parked blob, so a key an older build saves later is not mistaken for it. */
export function hashParkedOpenCodeGoApiKey(
  secrets: Pick<ProtectedSecretPersistence, 'sealedBlob'>
): string | null {
  const sealed = secrets.sealedBlob(LEGACY_OPENCODE_GO_API_KEY_SLOT)
  return sealed ? hashParkedValue(sealed) : null
}

/** 'superseded' stays in the profile for rollback and must never become the machine-wide key later. */
export type LegacyOpenCodeGoApiKeyOutcome = 'retained' | 'superseded' | 'dropped'

/** Prefer an existing main-owned key; drop the legacy slot only once it moved or duplicates that key. */
export async function migrateLegacyOpenCodeGoApiKey(
  secrets: LegacyOpenCodeGoApiKeySecrets,
  target: OpenCodeGoApiKeyTarget
): Promise<LegacyOpenCodeGoApiKeyOutcome> {
  const sealed = secrets.sealedBlob(LEGACY_OPENCODE_GO_API_KEY_SLOT)
  if (!sealed) {
    return 'retained'
  }
  try {
    // Another app identity may own this key; read failure must retain the legacy copy.
    const existing = (await target.has()) ? await target.read() : null
    await secrets.unsealAhead?.([{ slot: LEGACY_OPENCODE_GO_API_KEY_SLOT, ciphertext: sealed }])
    const { plaintext, status } = secrets.decryptWithStatus(
      LEGACY_OPENCODE_GO_API_KEY_SLOT,
      sealed,
      isLegacyPlaintextOpenCodeGoApiKey
    )
    // Decrypting clears the seal, and settings saves keep the parked key only while it is sealed.
    secrets.retainSealed(LEGACY_OPENCODE_GO_API_KEY_SLOT, sealed)
    if (existing === null) {
      if (status === 'unavailable' || !plaintext) {
        return 'retained'
      }
      const key = plaintext.trim()
      if (key) {
        await target.save(key)
      }
    } else {
      // Without a keyring, legacy plaintext is still comparable.
      const key = plaintext || (isLegacyPlaintextOpenCodeGoApiKey(sealed) ? sealed : '')
      if (key.trim() !== existing.trim()) {
        console.warn(
          '[opencode-go] Kept the existing saved API key; a different one stays in this profile.'
        )
        return 'superseded'
      }
    }
  } catch {
    // Preserve ciphertext and retry startup migration after disk/keychain failures.
    secrets.retainSealed(LEGACY_OPENCODE_GO_API_KEY_SLOT, sealed)
    console.warn('[opencode-go] Could not migrate the saved API key out of settings.')
    return 'retained'
  }
  if (secrets.sealedBlob(LEGACY_OPENCODE_GO_API_KEY_SLOT) !== sealed) {
    return 'retained'
  }
  secrets.removeRetainedBlob(LEGACY_OPENCODE_GO_API_KEY_SLOT)
  return 'dropped'
}
