import {
  HOST_COPY,
  hostCopyStatusRowCode,
  type McpSaveNotice
} from '../../../../src/shared/host-copy/host-copy'
import { translate, type Translate } from '../../i18n/mobile-i18n'
import { googleHostCopyText } from '../../bots/connectors/google-host-copy-text'

/** A host's fixed sentence in the phone's language; any other text is shown as the host sent it. */
export function hostCopyMessageText(
  message: string,
  t: Translate = translate,
  notice?: McpSaveNotice
): string {
  if (notice) {
    const params = { detail: notice.detail }
    switch (notice.code) {
      case 'mcpSettingSaved':
        return t('hostCopy.mcpSettingSaved', HOST_COPY.mcpSettingSaved, params).trim()
      case 'mcpSourceSettingSaved':
        return t('hostCopy.mcpSourceSettingSaved', HOST_COPY.mcpSourceSettingSaved, params).trim()
    }
  }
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
