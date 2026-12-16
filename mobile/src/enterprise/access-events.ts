import {
  parseRawManagedPolicy,
  type OrcaManagedPolicyLoadState
} from '../../../src/shared/orca-profiles/orca-managed-policy'

export type MobilePolicy =
  | Exclude<OrcaManagedPolicyLoadState, { status: 'invalid' }>
  | { status: 'invalid' }
type Membership = { orgIds: readonly string[]; verifiedAt: number }
export const unavailablePolicy: MobilePolicy = { status: 'invalid' }

export function readMobilePolicy(raw: unknown): MobilePolicy {
  const result = parseRawManagedPolicy(raw, 'mobile-mdm')
  // A present but empty or ambiguous allowlist must never silently remove a restriction.
  if (raw && typeof raw === 'object') {
    const seen = new Set<string>()
    for (const [key, value] of Object.entries(raw)) {
      const name = key.toLowerCase()
      if (
        !['requiresignin', 'allowedorgids', 'ssodomainhint', 'offlinegracehours'].includes(name)
      ) {
        continue
      }
      if (seen.has(name) || value == null) {
        return unavailablePolicy
      }
      if (
        name === 'allowedorgids' &&
        (result.status !== 'active' || !result.policy.allowedOrgIds?.length)
      ) {
        return unavailablePolicy
      }
      seen.add(name)
    }
  }
  return result
}

export function accessBlock(policy: MobilePolicy, identity: Membership | null, now: number) {
  if (policy.status === 'invalid') {
    return 'policy'
  }
  if (policy.status !== 'active' || !policy.policy.requireSignIn) {
    return null
  }
  if (!identity) {
    return 'signin'
  }
  const { allowedOrgIds, offlineGraceHours } = policy.policy
  if (
    !identity.orgIds.length ||
    (allowedOrgIds && !identity.orgIds.some((id) => allowedOrgIds.includes(id)))
  ) {
    return 'organization'
  }
  const age = now - identity.verifiedAt
  if (!Number.isFinite(age) || age < 0 || age >= offlineGraceHours * 3_600_000) {
    return 'expired'
  }
  return null
}

let currentPolicy: MobilePolicy = { status: 'none' }
const requests = new Set<() => void>()

export function updateMobilePolicy(policy: MobilePolicy) {
  currentPolicy = policy
}

export function isManagedSignInRequired(): boolean {
  return (
    currentPolicy.status === 'invalid' ||
    (currentPolicy.status === 'active' && currentPolicy.policy.requireSignIn)
  )
}

export function isEnterpriseIdentityAllowed(identity: Membership): boolean {
  return accessBlock(currentPolicy, identity, Date.now()) === null
}

export function requestEnterpriseSignIn() {
  for (const listener of requests) {
    listener()
  }
}

export function onEnterpriseSignInRequest(listener: () => void) {
  requests.add(listener)
  return () => {
    requests.delete(listener)
  }
}
