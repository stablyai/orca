import { isIP } from 'node:net'
import type { Context } from 'hono'
import { getConnInfo } from '@hono/node-server/conninfo'
import { z } from 'zod'
import { str } from './auth-primitives.js'

const authorize = z.object({
  client_id: str,
  response_type: z.literal('code'),
  redirect_uri: str,
  nonce: str,
  state: str,
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code_challenge_method: z.literal('S256'),
  local_profile_id: str
})
export type AuthRequest = z.infer<typeof authorize>

/** Accepts an authorize request only for this client and a loopback desktop callback. */
export function authRequestValidator(clientId: string) {
  return (params: Record<string, string>): AuthRequest | null => {
    const parsed = authorize.safeParse(params)
    if (!parsed.success || parsed.data.client_id !== clientId) {
      return null
    }
    try {
      const u = new URL(parsed.data.redirect_uri)
      if (
        u.protocol !== 'http:' ||
        u.hostname !== '127.0.0.1' ||
        !u.port ||
        u.pathname !== '/auth/callback' ||
        u.search ||
        u.hash ||
        u.username ||
        u.password
      ) {
        return null
      }
    } catch {
      return null
    }
    return parsed.data
  }
}

export type RateLimit = (
  c: Context,
  scope?: string,
  globalLimit?: number,
  limit?: number
) => { limited: boolean; failure: () => void }

/** Per-address and global failure counters over a one-minute window. */
export function rateLimiter(trustProxy: boolean | undefined) {
  const attempts = new Map<string, number[]>()
  const rate: RateLimit = (c, scope = 'login', globalLimit = 100, limit = 10) => {
    const now = Date.now()
    let address = 'unknown'
    try {
      address = getConnInfo(c).remote.address ?? 'unknown'
    } catch {}
    if (trustProxy) {
      const forwarded = c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim()
      if (forwarded && isIP(forwarded)) {
        address = forwarded
      }
    }
    const recent = (key: string) => (attempts.get(key) ?? []).filter((t) => t > now - 60_000)
    const key = `${scope}:ip:${address}`,
      globalKey = `${scope}:global`
    return {
      limited: recent(key).length >= limit || recent(globalKey).length >= globalLimit,
      failure: () => {
        const recordedAt = Date.now()
        for (const counter of Number.isFinite(globalLimit) ? [key, globalKey] : [key]) {
          attempts.set(counter, [
            ...(attempts.get(counter) ?? []).filter((t) => t > recordedAt - 60_000),
            recordedAt
          ])
        }
      }
    }
  }
  const prune = (now: number) => {
    for (const [ip, entries] of attempts) {
      if (!entries.some((t) => t > now - 60_000)) {
        attempts.delete(ip)
      }
    }
  }
  return { rate, prune }
}
