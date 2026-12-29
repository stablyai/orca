import { isPlainRecord } from '#shared/validation/plain-record'

export type CursorDesktopProfile = {
  accessToken: string | null
  email: string | null
  membershipType: string | null
  subscriptionStatus: string | null
}

export type CursorDesktopProfileReadResult =
  | { status: 'missing' }
  | { status: 'error'; error: string }
  | { status: 'ok'; profile: CursorDesktopProfile }

export function cursorProfileReadFailure(): CursorDesktopProfileReadResult {
  return { status: 'error', error: 'Unable to read the Cursor desktop login' }
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

// Validate structured-clone replies at the worker boundary.
export function parseCursorProfileReadResult(
  value: unknown
): CursorDesktopProfileReadResult | null {
  if (!isPlainRecord(value)) {
    return null
  }
  if (value.status === 'missing') {
    return { status: 'missing' }
  }
  if (value.status === 'error' && typeof value.error === 'string') {
    return { status: 'error', error: value.error }
  }
  if (value.status === 'ok' && isPlainRecord(value.profile)) {
    const { accessToken, email, membershipType, subscriptionStatus } = value.profile
    if (
      isNullableString(accessToken) &&
      isNullableString(email) &&
      isNullableString(membershipType) &&
      isNullableString(subscriptionStatus)
    ) {
      return {
        status: 'ok',
        profile: { accessToken, email, membershipType, subscriptionStatus }
      }
    }
  }
  return null
}
