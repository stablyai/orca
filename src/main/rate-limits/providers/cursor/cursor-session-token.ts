import { createHash } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'

const jwtPayloadSchema = lazyZodSchema(() =>
  z.object({ sub: z.unknown(), exp: z.unknown() }).partial()
)

export type CursorSessionToken = {
  raw: string
  /** WorkOS subject (`auth0|user_…`), the first half of the dashboard session cookie. */
  subject: string
  expiresAtMs: number | null
}

function decodeJwtPayload(token: string): z.infer<typeof jwtPayloadSchema> | null {
  const parts = token.split('.')
  if (parts.length < 2 || !parts[1]) {
    return null
  }
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    const parsed = jwtPayloadSchema.safeParse(
      JSON.parse(Buffer.from(padded, 'base64').toString('utf8'))
    )
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function parseCursorSessionToken(raw: string): CursorSessionToken | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    return null
  }
  const payload = decodeJwtPayload(trimmed)
  const subject = payload?.sub
  if (typeof subject !== 'string' || subject.trim().length === 0) {
    return null
  }
  const exp = payload?.exp
  return {
    raw: trimmed,
    subject: subject.trim(),
    expiresAtMs: typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : null
  }
}

export function isCursorSessionTokenExpired(
  token: CursorSessionToken,
  nowMs: number = Date.now()
): boolean {
  return token.expiresAtMs !== null && token.expiresAtMs <= nowMs
}

/** Value of the WorkosCursorSessionToken cookie: `<subject>::<jwt>`, URL-escaped. */
export function cursorSessionCookieValue(token: CursorSessionToken): string {
  return `${encodeURIComponent(token.subject)}%3A%3A${token.raw}`
}

/** Cookie the cursor.com dashboard sends: `<subject>::<jwt>`, URL-escaped. */
export function cursorSessionCookie(token: CursorSessionToken): string {
  return `WorkosCursorSessionToken=${cursorSessionCookieValue(token)}`
}

const REJECTED_CURSOR_TOKEN_TTL_MS = 60 * 60 * 1000
const MAX_REJECTED_CURSOR_TOKENS = 16
const rejectedCursorTokenUntil = new Map<string, number>()

function hashCursorToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex')
}

export function isCursorTokenRejected(raw: string, now = Date.now()): boolean {
  const hash = hashCursorToken(raw)
  const until = rejectedCursorTokenUntil.get(hash)
  if (until === undefined) {
    return false
  }
  if (until <= now) {
    rejectedCursorTokenUntil.delete(hash)
    return false
  }
  return true
}

export function rememberRejectedCursorToken(raw: string, now = Date.now()): void {
  const hash = hashCursorToken(raw)
  if (
    !rejectedCursorTokenUntil.has(hash) &&
    rejectedCursorTokenUntil.size >= MAX_REJECTED_CURSOR_TOKENS
  ) {
    for (const [k, until] of rejectedCursorTokenUntil) {
      if (until <= now) {
        rejectedCursorTokenUntil.delete(k)
      }
    }
    if (rejectedCursorTokenUntil.size >= MAX_REJECTED_CURSOR_TOKENS) {
      const oldest = rejectedCursorTokenUntil.keys().next().value
      if (oldest !== undefined) {
        rejectedCursorTokenUntil.delete(oldest)
      }
    }
  }
  rejectedCursorTokenUntil.set(hash, now + REJECTED_CURSOR_TOKEN_TTL_MS)
}

export function forgetRejectedCursorToken(raw: string): void {
  rejectedCursorTokenUntil.delete(hashCursorToken(raw))
}

export function clearRejectedCursorTokens(): void {
  rejectedCursorTokenUntil.clear()
}
