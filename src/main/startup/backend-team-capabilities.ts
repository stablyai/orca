import type { OrcaProfileSummary } from '#shared/orca-profiles/orca-profiles'
import { initializeTeamCapabilities } from '../orca-profiles/cloud-auth/initialize-team-capabilities'

type PendingTeamCapabilities = {
  key: string
  promise: Promise<void>
}

let current: PendingTeamCapabilities | null = null

/** Starts main's team-capability load once in backend mode without delaying first paint. */
export function startBackendTeamCapabilities(
  userDataPath: string,
  profile: OrcaProfileSummary
): Promise<void> {
  const key = `${userDataPath}\0${profile.id}`
  if (current?.key === key) {
    return current.promise
  }
  const promise = initializeTeamCapabilities(userDataPath, profile).catch((error: unknown) => {
    if (current?.promise === promise) {
      current = null
    }
    throw error
  })
  // Prevent an unhandled rejection if initialization fails before any consumer awaits it.
  void promise.catch(() => {})
  current = { key, promise }
  return promise
}

/** Awaits the shared backend-mode team-capability startup step before policy-gated subsystems serve. */
export function whenBackendTeamCapabilitiesReady(): Promise<void> {
  return current?.promise ?? Promise.resolve()
}

export function resetBackendTeamCapabilities(): void {
  current = null
}
