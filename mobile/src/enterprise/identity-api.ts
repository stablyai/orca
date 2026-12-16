import { z } from 'zod'
import { ENTERPRISE_AUTH_ORIGIN } from './identity-browser'

const nonempty = z.string().min(1)
export const sessionResponse = z.object({
  accessToken: nonempty,
  refreshToken: nonempty,
  expiresAt: z.number().positive(),
  cloud: z.object({ userId: nonempty, email: nonempty, activeOrgId: nonempty.optional() }),
  organizations: z.array(z.object({ orgId: nonempty, name: z.string() })).default([]),
  mfaRequired: z.object({ orgId: nonempty }).optional(),
  capabilities: z.object({
    teamPolicy: z
      .object({ mobileAccess: z.enum(['disabled', 'requireSignIn', 'unrestricted']).optional() })
      .optional()
  })
})
export type SessionResponse = z.infer<typeof sessionResponse>

export const proofResponse = z.object({
  proof: nonempty,
  expiresAt: z.number(),
  userId: nonempty,
  orgIds: z.array(nonempty)
})
export const hostResponse = z.object({
  orgIds: z.array(nonempty),
  userId: nonempty,
  expiresAt: z.number()
})

export class IdentityDenied extends Error {}

// Credentials go only to the pinned auth service. Never forward response bodies to error UI.
export async function postIdentity(
  route: 'session' | 'refresh' | 'org' | 'logout' | 'proof' | 'verify',
  body: object,
  accessToken?: string
): Promise<unknown> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10000)
  const path = route === 'proof' || route === 'verify' ? '/v1/mobile/auth/' : '/v1/desktop/auth/'
  try {
    const response = await fetch(ENTERPRISE_AUTH_ORIGIN + path + route, {
      method: 'POST',
      signal: controller.signal,
      redirect: 'error',
      credentials: 'omit',
      headers: {
        'Content-Type': 'application/json',
        ...(accessToken ? { Authorization: 'Bearer ' + accessToken } : {})
      },
      body: JSON.stringify(body)
    })
    if (!response.ok) {
      if ([400, 401, 403].includes(response.status)) {
        throw new IdentityDenied('enterprise_access_denied')
      }
      throw new Error('enterprise_service_unavailable')
    }
    return await response.json()
  } finally {
    clearTimeout(timeout)
  }
}

export async function exchangeIdentity(
  route: 'refresh' | 'session',
  body: object
): Promise<SessionResponse> {
  const result = sessionResponse.safeParse(await postIdentity(route, body))
  if (!result.success || result.data.expiresAt <= Date.now()) {
    throw new IdentityDenied('enterprise_session_invalid')
  }
  return result.data
}
