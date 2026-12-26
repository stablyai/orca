// Whether this host lets agents publish public artifact links, read live for the bot rules.
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import { isTeamFeatureBlocked } from '../../orca-profiles/cloud-auth/active-team-capabilities'

// Without a host (evals, tests) the rules keep the publish command; the command itself enforces the gate.
let readHostArtifactSharing: () => boolean = () => true

/** Binds the live host setting reader (`artifactSharingEnabled`). */
export function installBotArtifactSharingReader(read: () => boolean): void {
  readHostArtifactSharing = read
}

export function botArtifactPublishingOn(): boolean {
  return (
    readHostArtifactSharing() && !isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.artifactSharing)
  )
}
