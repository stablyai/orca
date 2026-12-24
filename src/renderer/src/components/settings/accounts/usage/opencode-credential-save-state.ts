import { credentialProtectionRefusalCause } from '../../../../../../shared/secure-storage/credential-protection-requirement'
import type { SecretAtRestProtection } from '../../../../../../shared/secure-storage/secret-at-rest-protection'

export type OpenCodeCredentialStatus = boolean | 'loading' | 'unavailable'

export type OpenCodeCredentialBadge =
  | 'checking'
  | 'unavailable'
  | 'not-saved'
  | 'saved-sealed'
  | 'saved-plaintext'
  | 'saved-unknown'

/** Only persisted explicit OS-sealed status earns the OS-keychain label; generic ciphertext stays honestly unknown. */
export function getOpenCodeCredentialBadge(
  status: OpenCodeCredentialStatus,
  protection: SecretAtRestProtection | null,
  osSealed: boolean
): OpenCodeCredentialBadge {
  if (status === 'loading') {
    return 'checking'
  }
  if (status === 'unavailable') {
    return 'unavailable'
  }
  if (!status) {
    return 'not-saved'
  }
  if (protection === 'plaintext') {
    return 'saved-plaintext'
  }
  return protection === 'sealed' && osSealed ? 'saved-sealed' : 'saved-unknown'
}

/** The refusal cause when main refused the save for missing OS-backed protection; null for other failures. */
export function getCredentialSaveRefusal(error: unknown): string | null {
  return credentialProtectionRefusalCause(error)
}
