import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'
import { ORCA_HOSTED_CLOUD_CONFIGURED } from '../../../shared/orca-cloud-policy'
import { readStoredTeamPolicySession } from '../cloud-session/profile-cloud-session-store'
import { initializeActiveTeamProfile } from './active-team-capabilities'

export async function initializeTeamCapabilities(
  userDataPath: string,
  profile: OrcaProfileSummary
): Promise<void> {
  const finish = initializeActiveTeamProfile(userDataPath, profile)
  if (!ORCA_HOSTED_CLOUD_CONFIGURED) {
    // A saved Orca Cloud team policy must not govern Kairo's local features.
    finish(undefined)
    return
  }
  if (profile.cloud) {
    finish(await readStoredTeamPolicySession(profile.id, userDataPath))
  }
}
