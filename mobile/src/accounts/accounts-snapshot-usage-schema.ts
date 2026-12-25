import * as z from 'zod'
import {
  CLAUDE_RESET_GRANT_ID_REGEX,
  CLAUDE_RESET_GRANT_KIND_ORDER,
  CLAUDE_RESET_LIMIT_TYPES
} from '../../../src/shared/agent-usage/rate-limits/claude-reset-grants'

export const TimestampSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
export const AccountIdSchema = z.string().min(1)

export const RateLimitWindowSchema = z
  .object({
    usedPercent: z.number().finite().min(0).max(100),
    // A window of unknown length arrives as 0; tolerate non-integer durations from newer/older hosts.
    windowMinutes: z
      .number()
      .finite()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .transform((value) => Math.round(value)),
    resetsAt: TimestampSchema.nullish().transform((value) => value ?? null),
    resetDescription: z
      .string()
      .nullish()
      .transform((value) => value ?? null)
  })
  .passthrough()

const RateLimitBucketSchema = RateLimitWindowSchema.extend({
  name: z.string().min(1)
}).passthrough()

const RateLimitResetCreditSchema = z
  .object({
    status: z.string().min(1),
    expiresAt: TimestampSchema.nullable(),
    grantedAt: TimestampSchema.nullable()
  })
  .passthrough()

const RateLimitResetCreditsSchema = z
  .object({
    availableCount: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    totalEarnedCount: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    nextExpiresAt: TimestampSchema.nullable().optional(),
    credits: z.array(RateLimitResetCreditSchema).optional()
  })
  .passthrough()

const ClaudeResetGrantSchema = z
  .object({
    id: z.string().regex(CLAUDE_RESET_GRANT_ID_REGEX),
    kind: z.enum(CLAUDE_RESET_GRANT_KIND_ORDER),
    resetsLeft: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    endsAt: TimestampSchema.nullable(),
    clears: z.array(z.enum(CLAUDE_RESET_LIMIT_TYPES))
  })
  .passthrough()

const ClaudeResetGrantsStateSchema = z
  .object({
    grants: z.array(ClaudeResetGrantSchema),
    exhausted: z.array(z.enum(CLAUDE_RESET_LIMIT_TYPES)),
    atLimit: z.boolean().optional(),
    nextGrantId: z.string().nullable().optional()
  })
  .passthrough()

// Names whose login a reading (or failed attempt) used; null id is System default. Malformed stamps name no one.
const UsageReadingAccountSchema = z.object({
  accountId: AccountIdSchema.nullable(),
  runtime: z.enum(['host', 'wsl']),
  wslDistro: z.string().min(1).nullable()
})

const ManagedUsageReadingAccountSchema = UsageReadingAccountSchema.extend({
  accountId: AccountIdSchema
})

const AntigravityUsageAccountSchema = z.object({
  id: AccountIdSchema.nullable(),
  email: z.string().nullable()
})

const UsageMetadataSchema = z
  .object({
    readingAccount: UsageReadingAccountSchema.optional().catch(undefined),
    attemptedAccount: UsageReadingAccountSchema.optional().catch(undefined),
    authFailureAccount: ManagedUsageReadingAccountSchema.optional().catch(undefined),
    // Malformed stamps stay present as unattributed so callers never treat them as legacy unstamped readings.
    account: AntigravityUsageAccountSchema.optional().catch({ id: null, email: null }),
    unverifiableOwner: z.boolean().optional().catch(true),
    unsupportedUsage: z.boolean().optional().catch(undefined)
  })
  .passthrough()

const PrepaidBalanceEntrySchema = z
  .object({
    currencyCode: z.string().min(1),
    total: z.number().finite(),
    granted: z.number().finite(),
    toppedUp: z.number().finite()
  })
  .passthrough()

const PrepaidAccountBalanceSchema = z
  .object({
    available: z.boolean(),
    entries: z.array(PrepaidBalanceEntrySchema)
  })
  .passthrough()

export const ProviderRateLimitsSchema = z
  .object({
    // Any provider the host polls, so a provider added on desktop decodes here too.
    provider: z.string().min(1),
    session: RateLimitWindowSchema.nullish().transform((value) => value ?? null),
    weekly: RateLimitWindowSchema.nullish().transform((value) => value ?? null),
    fableWeekly: RateLimitWindowSchema.nullish().catch(undefined),
    monthly: RateLimitWindowSchema.nullish().catch(undefined),
    prepaidBalance: PrepaidAccountBalanceSchema.nullish().catch(undefined),
    buckets: z
      .array(z.unknown())
      .nullable()
      .transform((items) => {
        if (!items) {
          return undefined
        }
        const parsed: z.infer<typeof RateLimitBucketSchema>[] = []
        for (const item of items) {
          const bucket = RateLimitBucketSchema.safeParse(item)
          if (bucket.success) {
            parsed.push(bucket.data)
          }
        }
        return parsed
      })
      .optional()
      .catch(undefined),
    rateLimitResetCredits: RateLimitResetCreditsSchema.nullable().optional(),
    claudeResetGrants: ClaudeResetGrantsStateSchema.nullish().catch(undefined),
    updatedAt: TimestampSchema,
    error: z
      .string()
      .nullish()
      .transform((value) => value ?? null),
    status: z.enum(['idle', 'fetching', 'ok', 'error', 'unavailable']),
    usageMetadata: UsageMetadataSchema.optional().catch(undefined)
  })
  .passthrough()

// The slots that carry accounts; their exact identity is checked against the slot below.
export const AccountProviderRateLimitsSchema = ProviderRateLimitsSchema.extend({
  provider: z.enum(['claude', 'codex'])
})
