import type { OrcaProfileSummary } from '#shared/orca-profiles/orca-profiles'
import {
  initializeTeamCapabilities,
  type TeamCapabilitiesLoadStatus
} from '../orca-profiles/cloud-auth/initialize-team-capabilities'

type TeamCapabilitiesTarget = {
  key: string
  userDataPath: string
  profile: OrcaProfileSummary
}

let target: TeamCapabilitiesTarget | null = null
let inFlight: Promise<TeamCapabilitiesLoadStatus> | null = null
let status: TeamCapabilitiesLoadStatus = 'unknown'

function runLoad(nextTarget: TeamCapabilitiesTarget): Promise<TeamCapabilitiesLoadStatus> {
  const promise = initializeTeamCapabilities(nextTarget.userDataPath, nextTarget.profile)
    .then((result): TeamCapabilitiesLoadStatus => {
      if (inFlight === promise) {
        status = result
      }
      return result
    })
    .catch((error: unknown): TeamCapabilitiesLoadStatus => {
      if (inFlight === promise) {
        status = 'unknown'
      }
      console.warn('[team-capabilities] Failed to initialize team capabilities:', error)
      return 'unknown'
    })
    .finally(() => {
      if (inFlight === promise) {
        inFlight = null
      }
    })
  inFlight = promise
  return promise
}

/** Starts main's team-capability load once in backend mode without delaying first paint. */
export function startBackendTeamCapabilities(
  userDataPath: string,
  profile: OrcaProfileSummary
): Promise<TeamCapabilitiesLoadStatus> {
  const key = `${userDataPath}\0${profile.id}`
  if (target?.key === key) {
    if (status === 'known') {
      return Promise.resolve('known')
    }
    if (inFlight) {
      return inFlight
    }
  } else {
    target = { key, userDataPath, profile }
    status = 'unknown'
    inFlight = null
  }
  return runLoad(target)
}

/** Awaits team-capability startup, retrying once more if a previous attempt stayed unknown. */
export function whenBackendTeamCapabilitiesReady(): Promise<TeamCapabilitiesLoadStatus> {
  if (status === 'known') {
    return Promise.resolve('known')
  }
  if (inFlight) {
    return inFlight
  }
  if (!target) {
    return Promise.resolve('unknown')
  }
  return runLoad(target)
}

/** Whether stored team rules for the active profile are known (false before load, on failure, or unreadable cloud rules). */
export function areBackendTeamCapabilitiesKnown(): boolean {
  return status === 'known'
}

export function resetBackendTeamCapabilities(): void {
  target = null
  inFlight = null
  status = 'unknown'
}
