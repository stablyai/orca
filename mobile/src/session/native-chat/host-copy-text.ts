import { HOST_COPY } from '../../../../src/shared/host-copy/host-copy'
import { translate, type Translate } from '../../i18n/mobile-i18n'
import { googleHostCopyText } from '../../bots/connectors/google-host-copy-text'

/** A host's fixed sentence in the phone's language; any other text is shown as the host sent it. */
export function hostCopyMessageText(message: string, t: Translate = translate): string {
  switch (message) {
    case HOST_COPY.transcriptUnavailable:
      return t('hostCopy.transcriptUnavailable', HOST_COPY.transcriptUnavailable)
    case HOST_COPY.mcpServerRemoved:
      return t('hostCopy.mcpServerRemoved', HOST_COPY.mcpServerRemoved)
    default:
      return message
  }
}

/** A host's coded copy (an error code it sent beside its English) in the phone's language; null for
 *  a code this reader doesn't know, so the caller shows the host's English. */
export function hostCopyCodeText(
  code: string | null | undefined,
  t: Translate,
  params?: Record<string, string>
): string | null {
  if (!code) {
    return null
  }
  switch (code) {
    case 'antigravitySigningInSelectLater':
      return t(
        'hostCopy.antigravitySigningInSelectLater',
        HOST_COPY.antigravitySigningInSelectLater
      )
    case 'antigravityIdentifyUnreachable':
      return t('hostCopy.antigravityIdentifyUnreachable', HOST_COPY.antigravityIdentifyUnreachable)
    case 'antigravityKeychainUnanswered':
      return t('hostCopy.antigravityKeychainUnanswered', HOST_COPY.antigravityKeychainUnanswered)
    case 'antigravityKeychainDenied':
      return t('hostCopy.antigravityKeychainDenied', HOST_COPY.antigravityKeychainDenied)
    case 'antigravityMultipleSignInRequests':
      return t(
        'hostCopy.antigravityMultipleSignInRequests',
        HOST_COPY.antigravityMultipleSignInRequests
      )
    case 'orcaAccountOrgPolicyInvalid':
      return typeof params?.error === 'string'
        ? t('hostCopy.orcaAccountOrgPolicyInvalid', HOST_COPY.orcaAccountOrgPolicyInvalid, {
            error: params.error
          })
        : null
    case 'orcaAccountOrgNotApproved':
      return t('hostCopy.orcaAccountOrgNotApproved', HOST_COPY.orcaAccountOrgNotApproved)
    default:
      return googleHostCopyText(code, t)
  }
}

/** A host result's coded sentence in the phone's language; no code or an unknown one keeps the host's English. */
export function hostCopyCodedText(
  code: unknown,
  english: string,
  t: Translate = translate
): string {
  switch (code) {
    case 'gitAmInProgress':
      return t('hostCopy.gitAmInProgress', HOST_COPY.gitAmInProgress)
    case 'noMergeInProgress':
      return t('hostCopy.noMergeInProgress', HOST_COPY.noMergeInProgress)
    default:
      return english
  }
}
