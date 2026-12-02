import { parseCursorSessionToken } from '../rate-limits/providers/cursor/cursor-session-token'

/** One cursor-agent login. The access token is the only identity the pool installs. */
export type CursorLoginSnapshot = {
  accessToken: string
  refreshToken: string | null
  apiKey: string | null
  authInfo: Record<string, unknown> | null
}

const SAFE_SECRET = /^[\w.~+/=-]+$/

/** `security -i` stores the secret unquoted, so anything else is refused. */
export function isSafeCursorSecret(value: string): boolean {
  return value.length > 0 && value.length <= 3000 && SAFE_SECRET.test(value)
}

export function cursorLoginSubject(accessToken: string): string {
  const parsed = parseCursorSessionToken(accessToken)
  if (!parsed) {
    throw new Error('Cursor signed in, but the login has no account id.')
  }
  return parsed.subject
}

export function cursorAuthText(info: Record<string, unknown> | null, key: string): string | null {
  const value = info?.[key]
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}
