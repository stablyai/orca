import { isIntegrationCredentialDecryptionError } from '#shared/secure-storage/integration-credential-errors'
import { translate } from '../../../i18n/mobile-i18n'

export function mobileLinearIssueReadFailure(error: unknown): string {
  return isIntegrationCredentialDecryptionError(error)
    ? translate(
        'tasks.listErrors.linearCredentialLocked',
        'Could not decrypt saved Linear credential. Approve Keychain access or reconnect Linear.'
      )
    : translate(
        'tasks.listErrors.loadLinearIssuesFailed',
        'Unable to load Linear issues. Try again.'
      )
}

/** A refused workspace stays refused, so its missing rows are the answer, not a failed read. */
export function throwLinearReadFailure(
  errors: readonly { type?: string; message: string }[] | undefined
): void {
  const failed = errors?.find((error) => error.type !== 'auth')
  if (failed) {
    throw new Error(failed.message)
  }
}
