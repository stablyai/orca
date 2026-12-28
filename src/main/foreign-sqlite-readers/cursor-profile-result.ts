import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

export type CursorDesktopProfile = {
  accessToken: string | null
  email: string | null
  membershipType: string | null
  subscriptionStatus: string | null
  teamId: string | null
}

export type CursorDesktopProfileReadResult =
  | { status: 'missing' }
  | { status: 'error'; error: string }
  | { status: 'ok'; profile: CursorDesktopProfile }

export function cursorProfileReadFailure(): CursorDesktopProfileReadResult {
  return { status: 'error', error: 'Unable to read the Cursor desktop login' }
}

const nullableString = lazyZodSchema(() => z.string().nullable())
const resultSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('missing') }),
    z.object({ status: z.literal('error'), error: z.string() }),
    z.object({
      status: z.literal('ok'),
      profile: z.object({
        accessToken: nullableString,
        email: nullableString,
        membershipType: nullableString,
        subscriptionStatus: nullableString,
        // Optional so a reader that has not restarted still yields a profile.
        teamId: z.string().nullish()
      })
    })
  ])
)

// Validate structured-clone replies at the worker boundary.
export function parseCursorProfileReadResult(
  value: unknown
): CursorDesktopProfileReadResult | null {
  const parsed = resultSchema.safeParse(value)
  if (!parsed.success) {
    return null
  }
  if (parsed.data.status !== 'ok') {
    return parsed.data
  }
  return {
    status: 'ok',
    profile: { ...parsed.data.profile, teamId: parsed.data.profile.teamId ?? null }
  }
}
