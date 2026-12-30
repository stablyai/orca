import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'
import { sessionBelongsToProfile } from '../cloud-session/profile-cloud-session-identity'
import {
  loadDesktopSession,
  readStoredTeamPolicySession
} from '../cloud-session/profile-cloud-session-store'
import { initializeManagedPolicy } from '../managed-policy/managed-policy-state'
import { initializeActiveTeamProfile } from './active-team-capabilities'

export type TeamCapabilitiesLoadStatus = 'known' | 'unknown'

export async function initializeTeamCapabilities(
  userDataPath: string,
  profile: OrcaProfileSummary
): Promise<TeamCapabilitiesLoadStatus> {
  await initializeManagedPolicy()
  const finish = initializeActiveTeamProfile(userDataPath, profile)
  if (!profile.cloud) {
    return 'known'
  }
  const result = await (loadDesktopSession(profile.id, userDataPath) ??
    readStoredTeamPolicySession(profile.id, userDataPath))
  const session = result?.status === 'found' ? result.session : undefined
  finish(session)
  return session && sessionBelongsToProfile(session, profile.cloud) ? 'known' : 'unknown'
}
