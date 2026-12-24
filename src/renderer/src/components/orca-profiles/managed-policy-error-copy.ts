// @protected-copy: the managed lock screen must say what is wrong with the IT policy, not a plugin's wording.
import type { Translate } from '@/i18n/use-translate'
import {
  MAX_MANAGED_OFFLINE_GRACE_HOURS,
  type OrcaManagedAuthGateState
} from '../../../../shared/orca-profiles/orca-managed-policy'

/** The policy error in the UI language; read failures carry no code and keep the English. */
export function managedPolicyErrorText(
  gate: Pick<OrcaManagedAuthGateState, 'error' | 'errorCode'>,
  t: Translate
): string | undefined {
  switch (gate.errorCode) {
    case 'not-object':
      return t(
        'orcaProfiles.managedPolicy.errors.notObject',
        'Managed policy must be a JSON object or dictionary.'
      )
    case 'invalid-require-sign-in':
      return t(
        'orcaProfiles.managedPolicy.errors.invalidRequireSignIn',
        'Invalid requireSignIn value in managed policy.'
      )
    case 'invalid-allowed-org-ids':
      return t(
        'orcaProfiles.managedPolicy.errors.invalidAllowedOrgIds',
        'Invalid allowedOrgIds value in managed policy.'
      )
    case 'invalid-sso-domain-hint':
      return t(
        'orcaProfiles.managedPolicy.errors.invalidSsoDomainHint',
        'Invalid ssoDomainHint value in managed policy.'
      )
    case 'invalid-offline-grace-hours':
      return t(
        'orcaProfiles.managedPolicy.errors.invalidOfflineGraceHours',
        'offlineGraceHours must be an integer between 1 and {{max}}.',
        { max: MAX_MANAGED_OFFLINE_GRACE_HOURS }
      )
    case 'invalid-disable-telemetry':
      return t(
        'orcaProfiles.managedPolicy.errors.invalidDisableTelemetry',
        'Invalid disableTelemetry value in managed policy.'
      )
    case 'invalid-disable-remote-access':
      return t(
        'orcaProfiles.managedPolicy.errors.invalidDisableRemoteAccess',
        'Invalid disableRemoteAccess value in managed policy.'
      )
    case 'allowed-org-ids-without-sign-in':
      return t(
        'orcaProfiles.managedPolicy.errors.allowedOrgIdsWithoutSignIn',
        'allowedOrgIds cannot be set when requireSignIn is false.'
      )
    case undefined:
      return gate.error
  }
}
