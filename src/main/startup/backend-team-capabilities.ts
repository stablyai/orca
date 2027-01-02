import type { BackendTeamRules } from '#shared/backend/backend-team-rules-contract'
import { orcaCloudTeamPolicySchema } from '#shared/orca-profiles/orca-cloud-team-policy-schema'
import type { OrcaProfileSummary } from '#shared/orca-profiles/orca-profiles'
import {
  areActiveTeamCapabilitiesKnown,
  observeActiveTeamProfile,
  observeActiveTeamSession
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import {
  initializeTeamCapabilities,
  type TeamCapabilitiesLoadStatus
} from '../orca-profiles/cloud-auth/initialize-team-capabilities'
import { initializeManagedPolicy } from '../orca-profiles/managed-policy/managed-policy-state'

type TeamCapabilitiesLoad = {
  root: string
  profileId: string
  managedPolicy: ReturnType<typeof initializeManagedPolicy>
  session: Promise<TeamCapabilitiesLoadStatus>
}

let current: TeamCapabilitiesLoad | null = null

/** Only device policy gates the first window. Browser sessions also wait for the saved rules. */
export function startBackendTeamCapabilities(
  root: string,
  profile: OrcaProfileSummary
): ReturnType<typeof initializeManagedPolicy> {
  if (current?.root === root && current.profileId === profile.id) {
    return current.managedPolicy
  }
  const managedPolicy = initializeManagedPolicy()
  current = {
    root,
    profileId: profile.id,
    managedPolicy,
    session: initializeTeamCapabilities(root, profile, managedPolicy).catch((error: unknown) => {
      console.warn('[team-capabilities] Failed to initialize team capabilities:', error)
      return 'unknown' as const
    })
  }
  return managedPolicy
}

export function applyBackendTeamRules({ profile, session, unreadable }: BackendTeamRules): void {
  if (current?.profileId !== profile.id) {
    return
  }
  if (session?.capabilities.teamPolicy) {
    const policy = orcaCloudTeamPolicySchema.safeParse(session.capabilities.teamPolicy)
    if (!policy.success) {
      return
    }
    session = { ...session, capabilities: { ...session.capabilities, teamPolicy: policy.data } }
  }
  observeActiveTeamProfile(current.root, profile)
  observeActiveTeamSession(current.root, profile.id, session ?? undefined, unreadable === true)
}

export function whenBackendTeamCapabilitiesReady(): Promise<TeamCapabilitiesLoadStatus> {
  return current?.session ?? Promise.resolve('unknown')
}

export function areBackendTeamCapabilitiesKnown(): boolean {
  return current !== null && areActiveTeamCapabilitiesKnown()
}

export function resetBackendTeamCapabilities(): void {
  current = null
}
