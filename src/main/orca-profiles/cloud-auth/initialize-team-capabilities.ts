import type { ActiveOrcaProfileState } from '../profile-index-store'
import { readStoredTeamPolicySession } from '../cloud-session/profile-cloud-session-store'
import { initializeManagedPolicy } from '../managed-policy/managed-policy-state'
import { initializeActiveTeamProfile } from './active-team-capabilities'

export async function initializeTeamCapabilities(
  userDataPath: string,
  { profile, index }: Pick<ActiveOrcaProfileState, 'profile' | 'index'>
): Promise<void> {
  await initializeManagedPolicy()
  const finish = initializeActiveTeamProfile(userDataPath, profile, index.profiles)
  if (profile.cloud) {
    finish(await readStoredTeamPolicySession(profile.id, userDataPath))
  }
}
