import type { OrcaCloudCapabilities } from '../../../shared/orca-profiles/orca-cloud-capabilities'
import { getGoverningTeamCapabilities } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import {
  activeMobileAccessContext,
  isActiveManagedAuthBlocked,
  onTeamCapabilitiesInvalidated
} from './active-team-capabilities'

export type MobileAccessPolicy = {
  mode: 'unrestricted' | 'requireSignIn' | 'disabled'
  orgIds: string[]
}

const blocked: MobileAccessPolicy = { mode: 'disabled', orgIds: [] }

function validIds(ids: unknown): ids is string[] {
  return (
    Array.isArray(ids) &&
    ids.length > 0 &&
    ids.every((id) => typeof id === 'string' && id.length > 0)
  )
}

/** Only explicit server policy from a governing org can release its existing restriction. */
export function mobileAccessLock(
  previous: string[] | undefined,
  capabilities?: OrcaCloudCapabilities
): string[] | undefined {
  const policy = getGoverningTeamCapabilities(capabilities)?.teamPolicy
  if (
    capabilities?.refreshedAtSource !== 'server' ||
    !policy?.mobileAccess ||
    !validIds(policy.orgIds) ||
    (policy.mobileAccess === 'unrestricted' && policy.mobileAccessOrgIds?.length)
  ) {
    return previous
  }
  const retained = validIds(previous) ? previous.filter((id) => !policy.orgIds.includes(id)) : []
  if (policy.mobileAccess !== 'unrestricted') {
    retained.push(
      ...(validIds(policy.mobileAccessOrgIds) ? policy.mobileAccessOrgIds : policy.orgIds)
    )
  }
  const lock = [...new Set(retained)].sort()
  if (
    validIds(previous) &&
    previous.length === lock.length &&
    previous.every((id, i) => id === lock[i])
  ) {
    return previous
  }
  return lock.length === 0 ? undefined : lock
}

export function getMobileAccessPolicy(): MobileAccessPolicy {
  const context = activeMobileAccessContext()
  const capabilities = context?.session?.capabilities
  const policy = getGoverningTeamCapabilities(capabilities)?.teamPolicy
  const required = policy?.mobileAccessOrgIds
  if (
    context?.switching ||
    isActiveManagedAuthBlocked() ||
    (capabilities?.flags.team_settings && !policy)
  ) {
    return blocked
  }
  // Pairing credentials span profiles. A personal profile must not unlock a managed host.
  for (const profile of context?.profiles ?? []) {
    const lock = profile.mobileAccessLockOrgIds
    if (
      lock !== undefined &&
      (!validIds(lock) || !validIds(required) || !lock.every((id) => required.includes(id)))
    ) {
      return blocked
    }
  }
  if (!policy?.mobileAccess || policy.mobileAccess === 'unrestricted') {
    return required?.length ? blocked : { mode: 'unrestricted', orgIds: [] }
  }
  if (
    policy.mobileAccess !== 'requireSignIn' ||
    capabilities?.refreshedAtSource !== 'server' ||
    !validIds(policy.mobileAccessOrgIds) ||
    !validIds(policy.orgIds) ||
    !policy.mobileAccessOrgIds.every((id) => policy.orgIds.includes(id))
  ) {
    return blocked
  }
  return { mode: 'requireSignIn', orgIds: [...policy.mobileAccessOrgIds].sort() }
}

export function mobileAccessScope(): string {
  const context = activeMobileAccessContext()
  const cloud = context?.profile.cloud
  return JSON.stringify([
    context?.root,
    context?.profile.id,
    context?.session && cloud?.userId,
    cloud?.cloudProfileId,
    cloud?.activeOrgId,
    getMobileAccessPolicy()
  ])
}

export function onMobileAccessPolicyChanged(listener: () => void): () => void {
  let scope = mobileAccessScope()
  return onTeamCapabilitiesInvalidated(() => {
    const next = mobileAccessScope()
    if (next !== scope) {
      scope = next
      listener()
    }
  })
}
