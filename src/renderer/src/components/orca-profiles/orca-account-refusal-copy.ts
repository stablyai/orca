// @protected-copy scope=file
import type { Translate } from '@/i18n/use-translate'
import { HOST_COPY } from '../../../../shared/host-copy/host-copy'

/** An Orca account organization-policy refusal in the UI language; null for any other code or a
 *  refusal missing its policy error, so the caller shows the host's English. */
export function orcaAccountRefusalText(
  code: string,
  t: Translate,
  params?: Record<string, string>
): string | null {
  switch (code) {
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
