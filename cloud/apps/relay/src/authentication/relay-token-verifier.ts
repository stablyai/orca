import { jwtVerify, type JWTVerifyGetKey } from 'jose'
import { z } from 'zod'
import type { RelayConfig } from '../config.js'
import { createStaleIfErrorJWKSet } from './stale-if-error-jwks.js'

const ClaimsSchema = z.object({
  sub: z.string().min(1),
  prof: z.string().min(1),
  org: z.string().min(1).optional(),
  relayHostId: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
  purpose: z.literal('host-control'),
  exp: z.number().int().positive()
})

export type RelayTokenClaims = z.infer<typeof ClaimsSchema>

export function createRelayTokenVerifier(
  config: RelayConfig,
  jwks: JWTVerifyGetKey = createStaleIfErrorJWKSet(new URL(config.jwksUrl))
): (token: string) => Promise<RelayTokenClaims | null> {
  return async (token) => {
    try {
      const verified = await jwtVerify(token, jwks, {
        issuer: config.authIssuer,
        audience: config.authAudience,
        algorithms: ['ES256']
      })
      const claims = ClaimsSchema.parse(verified.payload)
      return config.allowedUsers && !config.allowedUsers.has(claims.sub) ? null : claims
    } catch {
      return null
    }
  }
}

export function readBearer(value: string | undefined): string | null {
  const match = /^Bearer ([^\s]+)$/.exec(value ?? '')
  return match?.[1] ?? null
}
