import type { OrcaProfileSummary } from '#shared/orca-profiles/orca-profiles'
import {
  initializeTeamCapabilities,
  type TeamCapabilitiesLoadStatus
} from '../orca-profiles/cloud-auth/initialize-team-capabilities'

type TeamCapabilitiesLoad = {
  key: string
  promise: Promise<TeamCapabilitiesLoadStatus>
}

let current: TeamCapabilitiesLoad | null = null
let status: TeamCapabilitiesLoadStatus = 'unknown'

/** Starts main's team-capability load once in backend mode without delaying first paint. */
export function startBackendTeamCapabilities(
  userDataPath: string,
  profile: OrcaProfileSummary
): Promise<TeamCapabilitiesLoadStatus> {
  const key = `${userDataPath}\0${profile.id}`
  if (current?.key === key) {
    return current.promise
  }
  status = 'unknown'
  const load: TeamCapabilitiesLoad = {
    key,
    promise: initializeTeamCapabilities(userDataPath, profile)
      .then((result): TeamCapabilitiesLoadStatus => {
        if (current === load) {
          status = result
        }
        return result
      })
      .catch((error: unknown): TeamCapabilitiesLoadStatus => {
        if (current === load) {
          status = 'unknown'
        }
        console.warn('[team-capabilities] Failed to initialize team capabilities:', error)
        return 'unknown'
      })
  }
  current = load
  return load.promise
}

/** Awaits main's one startup team-capability load without rejecting so manual browsing can start. */
export function whenBackendTeamCapabilitiesReady(): Promise<TeamCapabilitiesLoadStatus> {
  return current?.promise ?? Promise.resolve('unknown')
}

/** Whether stored team rules for the active profile are known (false before load, on failure, or unreadable cloud rules). */
export function areBackendTeamCapabilitiesKnown(): boolean {
  return status === 'known'
}

export function resetBackendTeamCapabilities(): void {
  current = null
  status = 'unknown'
}
