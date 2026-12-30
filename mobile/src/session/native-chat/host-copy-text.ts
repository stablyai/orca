import { HOST_COPY, hostCopyStatusRowCode } from '../../../../src/shared/host-copy/host-copy'
import { translate, type Translate } from '../../i18n/mobile-i18n'
import { googleHostCopyText } from '../../../../src/shared/google/google-host-copy-text'
import { toolInputHostCopyText } from '../../../../src/shared/host-copy/tool-input-host-copy'
import { accountSignInHostCopyText } from './account-sign-in-host-copy-text'

/** A host's fixed sentence in the phone's language; any other text is shown as the host sent it. */
export function hostCopyMessageText(message: string, t: Translate = translate): string {
  switch (message) {
    case HOST_COPY.transcriptUnavailable:
      return t('hostCopy.transcriptUnavailable', HOST_COPY.transcriptUnavailable)
    case HOST_COPY.mcpServerRemoved:
      return t('hostCopy.mcpServerRemoved', HOST_COPY.mcpServerRemoved)
    case HOST_COPY.commandNotStarted:
      return t('hostCopy.commandNotStarted', HOST_COPY.commandNotStarted)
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
    case 'claudeLoginAlreadyUsed':
      return typeof params?.login === 'string' && typeof params.account === 'string'
        ? t('hostCopy.claudeLoginAlreadyUsed', HOST_COPY.claudeLoginAlreadyUsed, {
            login: params.login,
            account: params.account
          })
        : null
    case 'claudeLoginMismatch':
      return typeof params?.login === 'string' && typeof params.account === 'string'
        ? t('hostCopy.claudeLoginMismatch', HOST_COPY.claudeLoginMismatch, {
            login: params.login,
            account: params.account
          })
        : null
    case 'folderInaccessible':
      return typeof params?.path === 'string'
        ? t('hostCopy.folderInaccessible', HOST_COPY.folderInaccessible, { path: params.path })
        : null
    case 'claudeAccountAlreadyAdded':
      return t('hostCopy.claudeAccountAlreadyAdded', HOST_COPY.claudeAccountAlreadyAdded)
    default:
      return (
        accountSignInHostCopyText(code, t, params) ??
        googleHostCopyText(code, t) ??
        toolInputHostCopyText(code, t)
      )
  }
}

/** A host result's coded sentence in the phone's language; no code or an unknown one keeps the host's English. */
export function hostCopyCodedText(
  code: unknown,
  english: string,
  t: Translate = translate
): string {
  switch (code) {
    case 'agentCliUpdaterUnanswerablePrompt':
      return t(
        'hostCopy.agentCliUpdaterUnanswerablePrompt',
        HOST_COPY.agentCliUpdaterUnanswerablePrompt
      )
    case 'gitAmInProgress':
      return t('hostCopy.gitAmInProgress', HOST_COPY.gitAmInProgress)
    case 'noMergeInProgress':
      return t('hostCopy.noMergeInProgress', HOST_COPY.noMergeInProgress)
    default:
      return english
  }
}

/** A status row's fixed sentence in the UI language; null for any other row, which keeps the host's text. */
export function hostCopyStatusRowText(
  row: { text: string; tone?: string; providerFrame?: unknown },
  t: Translate = translate
): string | null {
  switch (hostCopyStatusRowCode(row)) {
    case 'claudeUnrenderableContent':
      return t('hostCopy.claudeUnrenderableContent', HOST_COPY.claudeUnrenderableContent)
    case 'piDialogTooLarge':
      return t('hostCopy.piDialogTooLarge', HOST_COPY.piDialogTooLarge)
    case null:
      return null
  }
}
