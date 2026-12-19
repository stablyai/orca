import { errorMessage } from '../../../../../../shared/errors/error-message'
import { isCredentialProtectionRefusal } from '../../../../../../shared/secure-storage/credential-protection-requirement'
import type { SecretAtRestProtection } from '../../../../../../shared/secure-storage/secret-at-rest-protection'

export type OpenCodeCredentialStatus = boolean | 'loading' | 'unavailable'

export type OpenCodeCredentialBadge =
  | 'checking'
  | 'unavailable'
  | 'not-saved'
  | 'saved-sealed'
  | 'saved-plaintext'

/** Actual at-rest protection wins over a generic saved state whenever a key exists. */
export function getOpenCodeCredentialBadge(
  status: OpenCodeCredentialStatus,
  protection: SecretAtRestProtection | null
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
  return protection === 'plaintext' ? 'saved-plaintext' : 'saved-sealed'
}

/** The refusal cause when main refused the save for missing OS-backed protection; null for other failures. */
export function getCredentialSaveRefusal(error: unknown): string | null {
  return isCredentialProtectionRefusal(error) ? errorMessage(error) : null
}
