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
