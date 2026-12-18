// @protected-copy scope=file
import type { Translate } from '@/i18n/use-translate'
import { HOST_COPY } from '../../../../shared/host-copy/host-copy'

/** A Topo account sign-in failure in the UI language; null for any other code or a
 *  message missing its parameters, so the caller shows the host's English. */
export function topoAccountRefusalText(
  code: string,
  t: Translate,
  params?: Record<string, string>
): string | null {
  switch (code) {
    case 'topoAccountCertificateFailed':
      return typeof params?.code === 'string'
        ? t('hostCopy.topoAccountCertificateFailed', HOST_COPY.topoAccountCertificateFailed, {
            code: params.code
          })
        : null
    case 'topoAccountOrgPolicyInvalid':
      return typeof params?.error === 'string'
        ? t('hostCopy.topoAccountOrgPolicyInvalid', HOST_COPY.topoAccountOrgPolicyInvalid, {
            error: params.error
          })
        : null
    case 'topoAccountOrgNotApproved':
      return t('hostCopy.topoAccountOrgNotApproved', HOST_COPY.topoAccountOrgNotApproved)
    default:
      return null
  }
}
