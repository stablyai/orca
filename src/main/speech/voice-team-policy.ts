import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../shared/orca-profiles/orca-cloud-team-policy'
import { CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR } from '../../shared/speech/dictation/host-dictation-error-messages'
import { isTeamFeatureBlocked } from '../orca-profiles/cloud-auth/active-team-capabilities'

/** Blocked means audio and dictated text stay on this computer: local speech models only. */
export function isCloudVoiceBlockedByTeam(): boolean {
  return isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.cloudVoice)
}

export function assertTeamAllowsCloudVoice(): void {
  if (isCloudVoiceBlockedByTeam()) {
    throw new Error(CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR)
  }
}
