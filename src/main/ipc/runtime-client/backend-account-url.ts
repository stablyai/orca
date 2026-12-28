import { cleanCloudServiceOrigin } from '#shared/network/cloud-service-url'
import {
  getOrcaCloudAuthConfig,
  isPackagedOrcaBuild
} from '../../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { cloudConsoleOrigin } from '../../orca-profiles/cloud-console/cloud-console-link'
import { readStoredTeamPolicySession } from '../../orca-profiles/cloud-session/profile-cloud-session-store'
import { sessionBelongsToProfile } from '../../orca-profiles/cloud-session/profile-cloud-session-identity'
import { readActiveProfileCloud } from '../../orca-profiles/profile-index-store'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { mainProcessState } from '../../startup/main-process-state'

export async function allowedAccountUrl(value: string): Promise<string | null> {
  const state = getOrcaCloudAuthConfig()
  if (!state.configured || !URL.canParse(value)) {
    return null
  }
  const url = new URL(value)
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) {
    return null
  }
  const { config } = state
  const authorize = new URL(config.authorizeEndpoint)
  if (
    (url.origin === authorize.origin && url.pathname === authorize.pathname) ||
    url.origin === new URL(config.apiBaseUrl).origin ||
    url.origin === cloudConsoleOrigin(config, process.env, !isPackagedOrcaBuild())
  ) {
    return url.href
  }

  // Only the active account can advertise another console origin.
  const profile = mainProcessState.activeOrcaProfile?.profile
  if (!profile) {
    return null
  }
  const root = getProfileUserDataPath()
  const stored = await readStoredTeamPolicySession(profile.id, root)
  if (
    stored.status !== 'found' ||
    cleanCloudServiceOrigin(stored.session.capabilities.consoleOrigin, false) !== url.origin
  ) {
    return null
  }
  const cloud = await readActiveProfileCloud(root)
  return cloud && sessionBelongsToProfile(stored.session, cloud) ? url.href : null
}
