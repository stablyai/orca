import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { stripAnsiEscapeSequences } from '../../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import type {
  ProviderRateLimits,
  RateLimitWindow,
  UsageRateLimitMetadata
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

/** Orca never renews a Grok login, so an expired one waits for the person to use Grok (#8497). */
export function grokSignInExpiredResult(metadata: UsageRateLimitMetadata): ProviderRateLimits {
  return grokUsageResult(
    'error',
    'Grok sign-in expired — run grok on the computer running Orca; sign in if prompted. No chat message is needed.',
    { failureKind: 'delegated-refresh-required', ...metadata }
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
      loginIdentity: grokLoginIdentity(session)
    }
  }
}

export function grokHelpListsUsage(help: string): boolean {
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
      if (line.trim().split(/[ \t]+/, 1)[0] === 'usage') {
        return true
      }
    }
  }
  if (sawCommandsHeader) {
    return false
  }
  for (const line of lines) {
    if (/^[ \t]+/.test(line) && line.trim().split(/[ \t]+/, 1)[0] === 'usage') {
      return true
    }
  }
  return false
}

export function grokRefusedPlanUsage(output: string): boolean {
  return /can['\u2019]?t show your plan['\u2019]?s usage here/i.test(
    stripAnsiEscapeSequences(output)
  )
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
  return {
    provider: 'grok',
    session: null,
    weekly: isMonthly ? null : window,
    ...(isMonthly ? { monthly: window } : {}),
    ...(tier ? { planType: tier } : {}),
    updatedAt: Date.now(),
    error: null,
    status: 'ok',
    usageMetadata: { source: 'cli', authProvenance, loginIdentity: grokLoginIdentity(session) }
  }
}
