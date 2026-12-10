import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export type KiroCliAuthKind = 'odic' | 'social' | 'external-idp'

export type KiroCliCredentials = {
  accessToken: string
  expiresAt: string | null
  profileArn: string | null
  region: string | null
  authKind: KiroCliAuthKind
}

export type KiroCliCredentialsReadResult =
  | { status: 'missing' }
  | { status: 'error'; error: string }
  | { status: 'ok'; credentials: KiroCliCredentials }

export function kiroCliCredentialsReadFailure(): KiroCliCredentialsReadResult {
  return { status: 'error', error: 'Unable to read the Kiro CLI login' }
}

const nullableString = lazyZodSchema(() => z.string().nullable())
const resultSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('missing') }),
    z.object({ status: z.literal('error'), error: z.string() }),
    z.object({
      status: z.literal('ok'),
      credentials: z.object({
        accessToken: z.string().min(1),
        expiresAt: nullableString,
        profileArn: nullableString,
        region: nullableString,
        authKind: z.enum(['odic', 'social', 'external-idp'])
      })
    })
  ])
)

// Validate structured-clone replies at the worker boundary.
export function parseKiroCliCredentialsReadResult(
  value: unknown
): KiroCliCredentialsReadResult | null {
  const parsed = resultSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
