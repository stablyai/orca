import * as z from 'zod'
import { translate } from '../i18n/mobile-i18n'

export const TimestampSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
export const AccountIdSchema = z.string().min(1)

const RateLimitWindowSchema = z
  .object({
    usedPercent: z.number().finite().min(0).max(100),
    // A window of unknown length arrives as 0; rejecting it would fail the whole snapshot.
    windowMinutes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    resetsAt: TimestampSchema.nullable(),
    resetDescription: z.string().nullable()
  })
  .passthrough()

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
    session: RateLimitWindowSchema.nullable(),
    weekly: RateLimitWindowSchema.nullable(),
    fableWeekly: RateLimitWindowSchema.nullable().optional(),
    monthly: RateLimitWindowSchema.nullable().optional(),
    prepaidBalance: PrepaidAccountBalanceSchema.nullable().optional().catch(undefined),
    buckets: z
      .array(RateLimitWindowSchema.extend({ name: z.string().min(1) }).passthrough())
      .optional(),
    rateLimitResetCredits: RateLimitResetCreditsSchema.nullable().optional(),
    updatedAt: TimestampSchema,
    error: z.string().nullable(),
    // What an 'ok' reading needs said beside it, e.g. Muse before its first turn in a window.
    notice: z.string().nullable().optional(),
    status: z.enum(['idle', 'fetching', 'ok', 'error', 'unavailable']),
    usageMetadata: UsageMetadataSchema.optional().catch(undefined)
  })
  .passthrough()

// The slots that carry accounts; their exact identity is checked against the slot below.
export const AccountProviderRateLimitsSchema = ProviderRateLimitsSchema.extend({
  provider: z.enum(['claude', 'codex'])
})

const InactiveAccountUsageSchema = z
  .object({
    accountId: AccountIdSchema,
    rateLimits: AccountProviderRateLimitsSchema.nullable(),
    updatedAt: TimestampSchema,
    isFetching: z.boolean()
  })
  .passthrough()

const AntigravityAccountUsageSchema = z
  .object({
    accountId: AccountIdSchema,
    email: z.string().nullable(),
    displayName: z.string().optional(),
    active: z.boolean(),
    selected: z.boolean().optional(),
    rateLimits: ProviderRateLimitsSchema.nullable()
  })
  .passthrough()

const RuntimeSelectionSchema = z
  .object({
    host: AccountIdSchema.nullable(),
    wsl: z.record(z.string().min(1), AccountIdSchema.nullable())
  })
  .passthrough()

export const RateLimitRuntimeTargetSchema = z
  .object({
    runtime: z.enum(['host', 'wsl']),
    wslDistro: z.string().min(1).nullable()
  })
  .passthrough()
  .superRefine((target, context) => {
    if (target.runtime === 'host' && target.wslDistro !== null) {
      context.addIssue({
        code: 'custom',
        message: 'Host rate-limit targets cannot name a WSL distro',
        path: ['wslDistro']
      })
    }
    if (
      target.runtime === 'wsl' &&
      target.wslDistro !== null &&
      target.wslDistro.trim() !== target.wslDistro
    ) {
      context.addIssue({
        code: 'custom',
        message: 'WSL rate-limit targets require an exact distro',
        path: ['wslDistro']
      })
    }
  })

const HostRateLimitRuntimeTarget = {
  runtime: 'host' as const,
  wslDistro: null
}

const ClaudeAccountSummarySchema = z
  .object({
    id: AccountIdSchema,
    email: z.string().min(1),
    displayName: z.string().optional(),
    managedAuthRuntime: z.enum(['host', 'wsl']).optional(),
    wslDistro: z.string().nullable().optional(),
    authMethod: z.enum(['subscription-oauth', 'unknown']).optional(),
    organizationUuid: z.string().nullable().optional(),
    organizationName: z.string().nullable().optional(),
    createdAt: TimestampSchema.optional(),
    updatedAt: TimestampSchema.optional(),
    lastAuthenticatedAt: TimestampSchema.optional(),
    // Its folder holds no login yet: Accounts offers Sign in.
    needsSignIn: z.literal(true).optional()
  })
  .passthrough()

const CodexAccountSummarySchema = z
  .object({
    id: AccountIdSchema,
    email: z.string().min(1),
    displayName: z.string().optional(),
    managedHomeRuntime: z.enum(['host', 'wsl']).optional(),
    wslDistro: z.string().nullable().optional(),
    providerAccountId: z.string().nullable().optional(),
    workspaceLabel: z.string().nullable().optional(),
    workspaceAccountId: z.string().nullable().optional(),
    createdAt: TimestampSchema.optional(),
    updatedAt: TimestampSchema,
    lastAuthenticatedAt: TimestampSchema.optional()
  })
  .passthrough()
  .superRefine((account, context) => {
    const runtime = account.managedHomeRuntime ?? 'host'
    if (runtime === 'host' && account.wslDistro != null) {
      context.addIssue({
        code: 'custom',
        message: 'Host Codex accounts cannot name a WSL distro',
        path: ['wslDistro']
      })
    }
    if (
      runtime === 'wsl' &&
      account.wslDistro != null &&
      account.wslDistro.trim() !== account.wslDistro
    ) {
      context.addIssue({
        code: 'custom',
        message: 'WSL Codex accounts require an exact distro',
        path: ['wslDistro']
      })
    }
  })

const ManagedDataAccountsStateSchema = z
  .object({
    accounts: z.array(
      z
        .object({
          id: AccountIdSchema,
          label: z.string().min(1),
          integrations: z.array(z.string()),
          createdAt: TimestampSchema
        })
        .passthrough()
    ),
    activeAccountId: AccountIdSchema.nullable()
  })
  .passthrough()

export const AccountsSnapshotSchema = z
  .object({
    // Older hosts omit managed OpenCode and Devin profiles.
    opencode: ManagedDataAccountsStateSchema.optional(),
    devin: ManagedDataAccountsStateSchema.optional(),
    claude: z
      .object({
        accounts: z.array(ClaudeAccountSummarySchema),
        activeAccountId: AccountIdSchema.nullable(),
        activeAccountIdsByRuntime: RuntimeSelectionSchema.optional()
      })
      .passthrough(),
    codex: z
      .object({
        accounts: z.array(CodexAccountSummarySchema),
        activeAccountId: AccountIdSchema.nullable(),
        activeAccountIdsByRuntime: RuntimeSelectionSchema.optional()
      })
      .passthrough(),
    rateLimits: z
      .object({
        claude: AccountProviderRateLimitsSchema.nullable(),
        codex: AccountProviderRateLimitsSchema.nullable(),
        // Older compatible hosts omit runtime target fields and retain host-only selection semantics.
        claudeTarget: RateLimitRuntimeTargetSchema.default(HostRateLimitRuntimeTarget),
        codexTarget: RateLimitRuntimeTargetSchema.default(HostRateLimitRuntimeTarget),
        antigravityTarget: RateLimitRuntimeTargetSchema.default(HostRateLimitRuntimeTarget),
        inactiveClaudeAccounts: z.array(InactiveAccountUsageSchema),
        inactiveCodexAccounts: z.array(InactiveAccountUsageSchema),
        antigravityAccounts: z.array(AntigravityAccountUsageSchema).optional().catch(undefined)
      })
      .passthrough()
  })
  .passthrough()
  .superRefine((snapshot, context) => {
    if (snapshot.rateLimits.claude && snapshot.rateLimits.claude.provider !== 'claude') {
      context.addIssue({
        code: 'custom',
        message: 'Claude limits use the wrong provider identity',
        path: ['rateLimits', 'claude', 'provider']
      })
    }
    if (snapshot.rateLimits.codex && snapshot.rateLimits.codex.provider !== 'codex') {
      context.addIssue({
        code: 'custom',
        message: 'Codex limits use the wrong provider identity',
        path: ['rateLimits', 'codex', 'provider']
      })
    }
    for (const [index, entry] of snapshot.rateLimits.inactiveClaudeAccounts.entries()) {
      if (entry.rateLimits && entry.rateLimits.provider !== 'claude') {
        context.addIssue({
          code: 'custom',
          message: 'Inactive Claude limits use the wrong provider identity',
          path: ['rateLimits', 'inactiveClaudeAccounts', index, 'rateLimits', 'provider']
        })
      }
    }
    for (const [index, entry] of snapshot.rateLimits.inactiveCodexAccounts.entries()) {
      if (entry.rateLimits && entry.rateLimits.provider !== 'codex') {
        context.addIssue({
          code: 'custom',
          message: 'Inactive Codex limits use the wrong provider identity',
          path: ['rateLimits', 'inactiveCodexAccounts', index, 'rateLimits', 'provider']
        })
      }
    }
  })

export type RateLimitWindow = z.infer<typeof RateLimitWindowSchema>
export type ProviderRateLimits = z.infer<typeof ProviderRateLimitsSchema>
export type AccountProviderRateLimits = z.infer<typeof AccountProviderRateLimitsSchema>
export type InactiveAccountUsage = z.infer<typeof InactiveAccountUsageSchema>
export type AntigravityAccountUsage = z.infer<typeof AntigravityAccountUsageSchema>
export type RateLimitRuntimeTarget = z.infer<typeof RateLimitRuntimeTargetSchema>
export type ClaudeAccountSummary = z.infer<typeof ClaudeAccountSummarySchema>
export type CodexAccountSummary = z.infer<typeof CodexAccountSummarySchema>
export type ManagedDataAccountsState = z.infer<typeof ManagedDataAccountsStateSchema>
export type AccountsSnapshot = z.infer<typeof AccountsSnapshotSchema>

export class AccountsSnapshotError extends Error {
  constructor() {
    super(
      translate(
        'components.accountsSnapshot.invalidSnapshot',
        'Invalid accounts snapshot from host'
      )
    )
    this.name = 'AccountsSnapshotError'
  }
}

export function decodeAccountsSnapshot(value: unknown): AccountsSnapshot {
  const result = AccountsSnapshotSchema.safeParse(value)
  if (!result.success) {
    throw new AccountsSnapshotError()
  }
  return result.data
}
