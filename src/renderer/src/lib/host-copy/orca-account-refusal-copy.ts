// @protected-copy scope=file
import type { Translate } from '@/i18n/use-translate'
import { HOST_COPY } from '../../../../shared/host-copy/host-copy'

/** An Orca account sign-in failure in the UI language; null for any other code or a
 *  message missing its parameters, so the caller shows the host's English. */
export function orcaAccountRefusalText(
  code: string,
  t: Translate,
  params?: Record<string, string>
): string | null {
  switch (code) {
    case 'orcaAccountCertificateFailed':
      return typeof params?.code === 'string'
        ? t('hostCopy.orcaAccountCertificateFailed', HOST_COPY.orcaAccountCertificateFailed, {
            code: params.code
          })
        : null
    case 'orcaAccountOrgPolicyInvalid':
      return typeof params?.error === 'string'
        ? t('hostCopy.orcaAccountOrgPolicyInvalid', HOST_COPY.orcaAccountOrgPolicyInvalid, {
            error: params.error
          })
        : null
    case 'orcaAccountOrgNotApproved':
      return t('hostCopy.orcaAccountOrgNotApproved', HOST_COPY.orcaAccountOrgNotApproved)
    default:
      return null
  }
}
