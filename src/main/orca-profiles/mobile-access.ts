import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { activeMobileAccessContext } from './cloud-auth/active-team-capabilities'
import {
  getMobileAccessPolicy,
  mobileAccessScope,
  type MobileAccessPolicy
} from './cloud-auth/mobile-access-policy'
import {
  getOrcaCloudAuthConfig,
  type OrcaCloudAuthConfig
} from './cloud-auth/profile-cloud-auth-config'
import { postAuthJson } from './cloud-auth/profile-cloud-client'
import { runWithFreshOrcaCloudSession } from './cloud-session/profile-cloud-session-refresh'

export {
  getMobileAccessPolicy,
  onMobileAccessPolicyChanged,
  type MobileAccessPolicy
} from './cloud-auth/mobile-access-policy'

export type MobileAccessGrant = {
  mobileHostProof: string
  readonly expiresAt: number
  revalidate: () => Promise<boolean>
}

const identity = lazyZodSchema(() =>
  z.object({
    orgIds: z.array(z.string().min(1)).min(1),
    userId: z.string().min(1),
    expiresAt: z.number().int().positive()
  })
)
const hostProof = lazyZodSchema(() => identity.extend({ proof: z.string().min(1) }))
const mobileLease = lazyZodSchema(() => identity.extend({ lease: z.string().min(1) }))

function postMobileAuth(
  config: OrcaCloudAuthConfig,
  action: 'proof' | 'verify' | 'revalidate',
  body: Record<string, unknown>,
  accessToken?: string
): Promise<unknown> {
  return postAuthJson(new URL(`/v1/mobile/auth/${action}`, config.apiBaseUrl).href, body, {
    accessToken,
    timeoutMs: 8_000
  })
}

function approvedOrgs(
  policy: MobileAccessPolicy,
  hostOrgIds: string[],
  activeOrgId?: string
): string[] {
  if (policy.mode === 'disabled') {
    return []
  }
  const required =
    policy.mode === 'requireSignIn' ? policy.orgIds : activeOrgId ? [activeOrgId] : hostOrgIds
  return required.every((id) => hostOrgIds.includes(id)) ? required : []
}

export async function verifyMobileAccessProof(
  proof: string,
  challenge: string
): Promise<MobileAccessGrant | null> {
  try {
    const policy = getMobileAccessPolicy()
    const scope = mobileAccessScope()
    const context = activeMobileAccessContext()
    const cloud = context?.profile.cloud
    const auth = getOrcaCloudAuthConfig()
    if (!context?.session || !cloud || !auth.configured || policy.mode === 'disabled') {
      return null
    }
    const { config } = auth
    const { root } = context
    const { userId } = cloud
    async function authorizeHost() {
      const active = activeMobileAccessContext()
      if (!active?.session || scope !== mobileAccessScope()) {
        return null
      }
      const issued = await runWithFreshOrcaCloudSession(config, active, root, (session) =>
        postMobileAuth(config, 'proof', { role: 'host', challenge }, session.accessToken)
      )
      if (issued.status !== 'ok' || scope !== mobileAccessScope()) {
        return null
      }
      const host = hostProof.parse(issued.value)
      return host.userId === userId && host.expiresAt > Date.now() ? host : null
    }

    const host = await authorizeHost()
    if (!host) {
      return null
    }
    const orgIds = approvedOrgs(policy, host.orgIds, cloud.activeOrgId)
    if (!orgIds.length) {
      return null
    }
    const mobile = mobileLease.parse(
      await postMobileAuth(config, 'verify', {
        role: 'mobile',
        proof,
        challenge,
        orgIds
      })
    )
    const required = policy.mode === 'requireSignIn' ? orgIds : mobile.orgIds
    let expiresAt = Math.min(mobile.expiresAt, host.expiresAt)
    if (
      scope !== mobileAccessScope() ||
      Date.now() >= expiresAt ||
      !required.every((id) => orgIds.includes(id) && mobile.orgIds.includes(id))
    ) {
      return null
    }

    let lease = mobile.lease
    return {
      mobileHostProof: host.proof,
      get expiresAt() {
        return expiresAt
      },
      async revalidate() {
        try {
          if (Date.now() >= expiresAt || scope !== mobileAccessScope()) {
            return false
          }
          const freshHost = await authorizeHost()
          if (!freshHost || !required.every((id) => freshHost.orgIds.includes(id))) {
            return false
          }
          const refreshed = mobileLease.parse(
            await postMobileAuth(config, 'revalidate', {
              role: 'mobile',
              lease
            })
          )
          const nextExpiry = Math.min(refreshed.expiresAt, freshHost.expiresAt)
          if (
            Date.now() >= Math.min(expiresAt, nextExpiry) ||
            scope !== mobileAccessScope() ||
            refreshed.userId !== mobile.userId ||
            !required.every((id) => refreshed.orgIds.includes(id))
          ) {
            return false
          }
          lease = refreshed.lease
          expiresAt = nextExpiry
          return true
        } catch {
          return false
        }
      }
    }
  } catch {
    return null
  }
}
