import type { OrcaProfileSummary } from '#shared/orca-profiles/orca-profiles'
import {
  createTeamCapabilitiesTracker,
  initializeTeamCapabilities,
  type TeamCapabilitiesLoadStatus
} from '../orca-profiles/cloud-auth/initialize-team-capabilities'

const tracker = createTeamCapabilitiesTracker((userDataPath, profile) =>
  initializeTeamCapabilities(userDataPath, profile)
)

/** Starts main's team-capability load once in backend mode without delaying first paint. */
export function startBackendTeamCapabilities(
  userDataPath: string,
  profile: OrcaProfileSummary
): Promise<TeamCapabilitiesLoadStatus> {
  return tracker.start(userDataPath, profile)
}

/** Awaits team-capability startup, retrying once more if a previous attempt stayed unknown. */
export function whenBackendTeamCapabilitiesReady(): Promise<TeamCapabilitiesLoadStatus> {
  return tracker.ensureReady()
}

/** Whether stored team rules for the active profile are known (false before load, on failure, or unreadable cloud rules). */
export function areBackendTeamCapabilitiesKnown(): boolean {
  return tracker.isKnown()
}

export function resetBackendTeamCapabilities(): void {
  tracker.reset()
}
