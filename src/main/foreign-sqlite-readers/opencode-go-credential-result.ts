import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

/** `opencode-go` is a /connect Go key; `opencode` is the OpenCode Console sign-in, scoped by org. */
export type OpenCodeGoStoredCredential =
  | { status: 'found'; integration: 'opencode-go'; key: string }
  | { status: 'found'; integration: 'opencode'; key: string; orgId: string }
  | { status: 'missing' }

export type OpenCodeGoStoredCredentialRead = OpenCodeGoStoredCredential | { status: 'unreadable' }

export function openCodeGoStoredCredentialUnreadable(): OpenCodeGoStoredCredentialRead {
  return { status: 'unreadable' }
}

const tokenSchema = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(4096)
    .regex(/^[\x21-\x7e]+$/)
)
const resultSchema = lazyZodSchema(() =>
  z.union([
    z.object({ status: z.literal('missing') }),
    z.object({
      status: z.literal('found'),
      integration: z.literal('opencode-go'),
      key: tokenSchema
    }),
    z.object({
      status: z.literal('found'),
      integration: z.literal('opencode'),
      key: tokenSchema,
      orgId: z
        .string()
        .min(1)
        .max(256)
        .regex(/^[A-Za-z0-9_-]+$/)
    })
  ])
)

// Validate structured-clone replies at the worker boundary; values become HTTP header text.
export function parseOpenCodeGoStoredCredential(value: unknown): OpenCodeGoStoredCredential | null {
  const parsed = resultSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
