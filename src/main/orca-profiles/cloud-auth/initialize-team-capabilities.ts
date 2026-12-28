import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'
import { sessionBelongsToProfile } from '../cloud-session/profile-cloud-session-identity'
import { readStoredTeamPolicySession } from '../cloud-session/profile-cloud-session-store'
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
  const session = await readStoredTeamPolicySession(profile.id, userDataPath)
  finish(session)
  return session && sessionBelongsToProfile(session, profile.cloud) ? 'known' : 'unknown'
}

export type TeamCapabilitiesTracker = {
  start(userDataPath: string, profile: OrcaProfileSummary): Promise<TeamCapabilitiesLoadStatus>
  ensureReady(): Promise<TeamCapabilitiesLoadStatus>
  isKnown(): boolean
  reset(): void
}

/** Tracks stored team-capability readiness and coalesces retries until a load returns known. */
export function createTeamCapabilitiesTracker(
  load: (
    userDataPath: string,
    profile: OrcaProfileSummary
  ) => Promise<TeamCapabilitiesLoadStatus> = initializeTeamCapabilities
): TeamCapabilitiesTracker {
  let target: { key: string; userDataPath: string; profile: OrcaProfileSummary } | null = null
  let inFlight: Promise<TeamCapabilitiesLoadStatus> | null = null
  let status: TeamCapabilitiesLoadStatus = 'unknown'

  const run = (next: NonNullable<typeof target>): Promise<TeamCapabilitiesLoadStatus> => {
    const promise: Promise<TeamCapabilitiesLoadStatus> = load(next.userDataPath, next.profile)
      .then((result) => (inFlight === promise ? (status = result) : result))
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

  return {
    start(userDataPath, profile) {
      const key = `${userDataPath}\0${profile.id}`
      if (target?.key === key) {
        return status === 'known' ? Promise.resolve('known') : (inFlight ?? run(target))
      }
      target = { key, userDataPath, profile }
      status = 'unknown'
      inFlight = null
      return run(target)
    },
    ensureReady: () =>
      status === 'known'
        ? Promise.resolve('known')
        : (inFlight ?? (target ? run(target) : Promise.resolve('unknown'))),
    isKnown: () => status === 'known',
    reset() {
      target = null
      inFlight = null
      status = 'unknown'
    }
  }
}
