import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { stripAnsiEscapeSequences } from '../../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import type {
  ProviderRateLimits,
  RateLimitWindow,
  UsageRateLimitMetadata,
  UsageReadingAccount
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { GrokAuthSession } from './grok-auth'
import { formatUsageLimitResetClock } from '../../../../shared/agent-session/failures/agent-session-usage-limit'

const WEEKLY_WINDOW_MINUTES = 10_080
const MONTHLY_WINDOW_MINUTES = 43_200

const grokCliUsageSchema = lazyZodSchema(() =>
  z.object({
    status: z.literal('ok'),
    plan: z.string().nullish(),
    period: z.string().nullish(),
    usedPercent: z.number().finite(),
    resetsAt: z.string().nullish()
  })
)

export type GrokMoneyVal = { val?: string | number }
export type GrokUsagePeriod = { type?: string; start?: string; end?: string }
export type GrokBillingConfig = {
  creditUsagePercent?: number
  currentPeriod?: GrokUsagePeriod
  billingPeriodStart?: string
  billingPeriodEnd?: string
  subscriptionTier?: string
  monthlyLimit?: GrokMoneyVal
  used?: GrokMoneyVal
  onDemandCap?: GrokMoneyVal
  onDemandUsed?: GrokMoneyVal
  prepaidBalance?: GrokMoneyVal
  isUnifiedBillingUser?: boolean
}
export type GrokBillingResponse = GrokBillingConfig & { config?: GrokBillingConfig }

// Flat monthly/on-demand payloads can omit percent; testing percent alone falsely reports missing config (#15740).
const FLAT_BILLING_FIELDS: readonly (keyof GrokBillingConfig)[] = [
  'creditUsagePercent',
  'currentPeriod',
  'billingPeriodStart',
  'billingPeriodEnd',
  'subscriptionTier',
  'monthlyLimit',
  'used',
  'onDemandCap',
  'onDemandUsed',
  'prepaidBalance'
]

export function resolveGrokBillingConfig(data: GrokBillingResponse): GrokBillingConfig | null {
  if (data.config) {
    return data.config
  }
  return FLAT_BILLING_FIELDS.some((field) => data[field] !== undefined) ? data : null
}

export function grokUsageResult(
  status: ProviderRateLimits['status'],
  error: string | null,
  usageMetadata?: UsageRateLimitMetadata
): ProviderRateLimits {
  return {
    provider: 'grok',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error,
    status,
    ...(usageMetadata ? { usageMetadata } : {})
  }
}

/** Host account identity for provenance checks without storing raw tokens or changing UI labels. */
export function grokSessionAttemptedAccount(
  session: Pick<GrokAuthSession, 'email' | 'userId'>
): UsageReadingAccount | undefined {
  const accountId = session.email?.trim().toLowerCase() || session.userId?.trim() || null
  return accountId ? { accountId, runtime: 'host', wslDistro: null } : undefined
}

export function grokCliUnsupportedResult(
  reason: 'binary' | 'plan',
  attemptedAccount?: UsageReadingAccount
): ProviderRateLimits {
  return grokUsageResult(
    'unavailable',
    'Grok usage is not available yet for Grok Build 2.0 sign-ins',
    {
      unsupportedUsage: true,
      ...(reason === 'plan'
        ? {
            source: 'cli',
            failureKind: 'usage-unavailable',
            ...(attemptedAccount ? { attemptedAccount } : {})
          }
        : {})
    }
  )
}

/** Account-specific `grok usage` plan rejection; does not prove a recent unreset reading expired. */
export function isGrokCliPlanUnsupportedUsage(limits: ProviderRateLimits): boolean {
  return (
    limits.provider === 'grok' &&
    limits.status === 'unavailable' &&
    limits.usageMetadata?.source === 'cli' &&
    limits.usageMetadata?.unsupportedUsage === true &&
    limits.usageMetadata?.failureKind === 'usage-unavailable'
  )
}

/** True when a Grok CLI plan rejection lacks a comparable identity for an identity-bearing previous reading. */
export function hasUnverifiableGrokPlanRejectionIdentity(
  previous: ProviderRateLimits,
  fresh: ProviderRateLimits
): boolean {
  if (!isGrokCliPlanUnsupportedUsage(fresh)) {
    return false
  }
  const previousSlot =
    previous.usageMetadata?.readingAccount ?? previous.usageMetadata?.attemptedAccount
  const freshSlot = fresh.usageMetadata?.attemptedAccount
  if (previousSlot !== undefined || freshSlot !== undefined) {
    return previousSlot === undefined || freshSlot === undefined
  }
  return (
    previous.usageMetadata?.authProvenance !== undefined &&
    fresh.usageMetadata?.authProvenance === undefined
  )
}

export function parseGrokResetDescription(isoString: string | null | undefined): string | null {
  const resetsAt = isoString ? Date.parse(isoString) : Number.NaN
  return Number.isNaN(resetsAt)
    ? null
    : formatUsageLimitResetClock(resetsAt, Date.now(), undefined, { short: true })
}

/** Undefined when the login is unnamed, so two unnamed logins never count as the same one. */
export function grokLoginIdentity(
  session: Pick<GrokAuthSession, 'email' | 'userId'>
): string | undefined {
  return session.userId?.trim() || session.email?.trim() || undefined
}

export function billingUsageResult(
  windows: { weekly?: RateLimitWindow | null; monthly?: RateLimitWindow | null },
  subscriptionTier: string | undefined,
  session: GrokAuthSession
): ProviderRateLimits {
  const tier = subscriptionTier?.trim()
  const authLabel = session.email?.trim() || session.userId || 'Grok account'
  const provenance = tier ? `${authLabel} (${tier})` : authLabel
  const attemptedAccount = grokSessionAttemptedAccount(session)
  return {
    provider: 'grok',
    session: null,
    weekly: windows.weekly ?? null,
    ...(windows.monthly ? { monthly: windows.monthly } : {}),
    updatedAt: Date.now(),
    error: null,
    status: 'ok',
    usageMetadata: {
      source: 'oauth',
      authProvenance: provenance,
      loginIdentity: grokLoginIdentity(session),
      ...(attemptedAccount ? { attemptedAccount } : {})
    }
  }
}

export function grokHelpListsSubcommand(
  help: string,
  command: 'usage' | 'sessions' | 'models'
): boolean {
  const lines = stripAnsiEscapeSequences(help).split(/\r?\n/)
  let inCommands = false
  let sawCommandsHeader = false
  for (const line of lines) {
    if (/^[ \t]*Commands:[ \t]*$/i.test(line)) {
      inCommands = true
      sawCommandsHeader = true
      continue
    }
    if (inCommands) {
      if (line.length > 0 && !/^[ \t]/.test(line)) {
        inCommands = false
        continue
      }
      if (line.trim().split(/[ \t]+/, 1)[0] === command) {
        return true
      }
    }
  }
  if (sawCommandsHeader) {
    return false
  }
  for (const line of lines) {
    if (/^[ \t]+/.test(line) && line.trim().split(/[ \t]+/, 1)[0] === command) {
      return true
    }
  }
  return false
}

/** Whether the CLI's argument parser refused `usage --json`, so this binary cannot report usage. */
export function grokRejectedUsageCommand(output: string): boolean {
  return /unknown (?:command|subcommand|flag)|unrecognized (?:command|subcommand|option|flag|argument)|unexpected argument/i.test(
    output
  )
}

export function parseGrokCliUsageStdout(
  stdout: string,
  session: Pick<GrokAuthSession, 'email' | 'userId'>
): ProviderRateLimits | null {
  const trimmed = stdout.trim()
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start === -1 || end < start) {
    return null
  }
  let raw: unknown
  try {
    raw = JSON.parse(trimmed.slice(start, end + 1))
  } catch {
    return null
  }
  const parsed = grokCliUsageSchema.safeParse(raw)
  if (!parsed.success) {
    return null
  }
  const { plan, period, usedPercent, resetsAt } = parsed.data
  const resetsAtMs = resetsAt ? Date.parse(resetsAt) : Number.NaN
  const isMonthly = period?.trim().toLowerCase() === 'monthly'
  const window: RateLimitWindow = {
    usedPercent: Math.min(100, Math.max(0, usedPercent)),
    windowMinutes: isMonthly ? MONTHLY_WINDOW_MINUTES : WEEKLY_WINDOW_MINUTES,
    resetsAt: Number.isFinite(resetsAtMs) ? resetsAtMs : null,
    resetDescription: parseGrokResetDescription(resetsAt)
  }
  const tier = plan?.trim()
  const authLabel = session.email?.trim() || session.userId || 'Grok account'
  const authProvenance = tier ? `${authLabel} (${tier})` : authLabel
  const attemptedAccount = grokSessionAttemptedAccount(session)
  return {
    provider: 'grok',
    session: null,
    weekly: isMonthly ? null : window,
    ...(isMonthly ? { monthly: window } : {}),
    ...(tier ? { planType: tier } : {}),
    updatedAt: Date.now(),
    error: null,
    status: 'ok',
    usageMetadata: {
      source: 'cli',
      authProvenance,
      loginIdentity: grokLoginIdentity(session),
      ...(attemptedAccount ? { attemptedAccount } : {})
    }
  }
}
