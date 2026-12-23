// @protected-copy scope=file
import type { Translate } from '@/i18n/use-translate'
import { HOST_COPY } from '../../../../shared/host-copy/host-copy'

/** Null for any other code or missing names, so the caller shows the host's English. */
export function claudeHostCopyText(
  code: string,
  t: Translate,
  params?: Record<string, string>
): string | null {
  switch (code) {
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
    case 'claudeAccountAlreadyAdded':
      return t('hostCopy.claudeAccountAlreadyAdded', HOST_COPY.claudeAccountAlreadyAdded)
    default:
      return null
  }
}
