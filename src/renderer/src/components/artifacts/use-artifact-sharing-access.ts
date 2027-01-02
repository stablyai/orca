import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'

/** What stands between this user and a public link: account, team policy and the sharing setting. */
export function useArtifactSharingAccess(): {
  signedIn: boolean
  signingIn: boolean
  signInUnavailable: boolean
  teamBlocked: boolean
  sharingEnabled: boolean
  canTurnOnSharing: boolean
  sharingAllowed: boolean
  canShare: boolean
  accountKey: string | null
} {
  const authStatus = useAppStoreKey('orcaProfileAuthStatus')
  const settings = useAppStoreKey('settings')
  const signedIn = authStatus?.state === 'connected'
  const signingIn = useAppStoreKey('orcaProfileSignInProgress', Boolean)
  const signInUnavailable = authStatus?.configured === false && !signedIn
  const teamBlocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.artifactSharing)
  const sharingEnabled = !teamBlocked && settings?.artifactSharingEnabled === true
  // A web client cannot grant this; only its host's Settings can.
  const canTurnOnSharing =
    !teamBlocked && !sharingEnabled && settings !== null && !isWebClientLocation()
  const sharingAllowed = sharingEnabled || canTurnOnSharing
  const canShare = sharingAllowed && (signedIn || authStatus?.configured === true)
  const accountKey =
    authStatus?.state === 'connected'
      ? JSON.stringify([
          authStatus.activeProfileId,
          authStatus.cloud?.userId ?? null,
          authStatus.cloud?.cloudProfileId ?? null,
          authStatus.cloud?.activeOrgId ?? null
        ])
      : null
  return {
    signedIn,
    signingIn,
    signInUnavailable,
    teamBlocked,
    sharingEnabled,
    canTurnOnSharing,
    sharingAllowed,
    canShare,
    accountKey
  }
}
