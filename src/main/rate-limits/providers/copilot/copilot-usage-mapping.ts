import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  COPILOT_AIC_BUCKET_NAME,
  COPILOT_CHAT_BUCKET_NAME,
  COPILOT_COMPLETIONS_BUCKET_NAME
} from '#shared/agent-usage/rate-limits/copilot-usage-buckets'
import type {
  ProviderRateLimits,
  RateLimitBucket
} from '#shared/agent-usage/rate-limits/rate-limit-types'

const MONTHLY_WINDOW_MINUTES = 43_200

const copilotQuotaSnapshotSchema = lazyZodSchema(() =>
  z.object({
    entitlement: z.number().optional(),
    remaining: z.number().optional(),
    quota_remaining: z.number().optional(),
    percent_remaining: z.number().optional(),
    credits_used: z.number().optional(),
    unlimited: z.boolean().optional(),
    overage_permitted: z.boolean().optional(),
    has_quota: z.boolean().optional()
  })
)

const copilotLegacyQuotaCountsSchema = lazyZodSchema(() =>
  z.object({
    chat: z.number().optional(),
    completions: z.number().optional()
  })
)

export const copilotUserResponseSchema = lazyZodSchema(() =>
  z.object({
    login: z.string().trim().min(1).optional(),
    // Why lenient: the SKU only drives the plan label, so an odd value must not fail the parse.
    access_type_sku: z.string().optional().catch(undefined),
    copilot_plan: z.string().trim().min(1).optional(),
    endpoints: z.object({ api: z.string().trim().min(1).optional() }).optional(),
    quota_reset_date_utc: z.string().trim().min(1).optional(),
    quota_reset_date: z.string().trim().min(1).optional(),
    // Why lenient: Copilot Free's reset and legacy quotas may be null on other SKUs.
    limited_user_reset_date: z.string().trim().min(1).optional().catch(undefined),
    monthly_quotas: copilotLegacyQuotaCountsSchema.optional().catch(undefined),
    limited_user_quotas: copilotLegacyQuotaCountsSchema.optional().catch(undefined),
    quota_snapshots: z
      .object({
        premium_interactions: copilotQuotaSnapshotSchema.optional(),
        chat: copilotQuotaSnapshotSchema.optional(),
        completions: copilotQuotaSnapshotSchema.optional()
      })
      .optional()
  })
)

export type CopilotUserResponse = z.infer<typeof copilotUserResponseSchema>
type CopilotQuotaSnapshot = z.infer<typeof copilotQuotaSnapshotSchema>

export function formatCopilotPlanType(
  response: Pick<CopilotUserResponse, 'access_type_sku' | 'copilot_plan'> | null | undefined
): string | null {
  // Why: GitHub reports Copilot Free as copilot_plan 'individual' (same as Pro); only the SKU differs.
  if (response?.access_type_sku === 'free_limited_copilot') {
    return 'Free'
  }
  const rawPlan = response?.copilot_plan
  const normalized = rawPlan?.trim().toLowerCase()
  if (!normalized) {
    return null
  }
  switch (normalized) {
    case 'individual_max':
    case 'copilot_max':
      return 'Max'
    case 'individual_pro':
    case 'individual':
    case 'copilot_pro':
      return 'Pro'
    case 'individual_pro_plus':
    case 'copilot_pro_plus':
      return 'Pro+'
    case 'individual_free':
    case 'free':
      return 'Free'
    case 'business':
    case 'copilot_for_business':
      return 'Business'
    case 'enterprise':
    case 'copilot_for_enterprise':
      return 'Enterprise'
    default:
      return rawPlan?.trim() ?? null
  }
}

export function parseCopilotResetAt(response: CopilotUserResponse): number | null {
  const raw =
    response.quota_reset_date_utc ?? response.quota_reset_date ?? response.limited_user_reset_date
  if (!raw) {
    return null
  }
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : null
}

function usedPercentFromSnapshot(snapshot: CopilotQuotaSnapshot | undefined): number | null {
  if (!snapshot) {
    return null
  }
  if (snapshot.unlimited === true) {
    return 0
  }
  // Why: a zero entitlement means the plan includes no allowance (e.g. Free premium
  // requests); percent_remaining 0 there is not "100% used". has_quota is not used
  // because it is also false for an exhausted quota, which must still read 100%.
  if (snapshot.entitlement === 0) {
    return null
  }
  if (
    typeof snapshot.percent_remaining === 'number' &&
    Number.isFinite(snapshot.percent_remaining)
  ) {
    const used = 100 - snapshot.percent_remaining
    return Math.round(Math.max(0, Math.min(100, used)) * 10) / 10
  }
  if (
    typeof snapshot.entitlement === 'number' &&
    snapshot.entitlement > 0 &&
    typeof snapshot.remaining === 'number' &&
    Number.isFinite(snapshot.remaining)
  ) {
    const used = ((snapshot.entitlement - snapshot.remaining) / snapshot.entitlement) * 100
    return Math.round(Math.max(0, Math.min(100, used)) * 10) / 10
  }
  return null
}

// Why: premium_interactions carries the org-budget signal for "unlimited" seats, and
// has_quota false is the only sign that budget ran out (percent_remaining stays 100).
function aicUsedPercentFromSnapshot(snapshot: CopilotQuotaSnapshot | undefined): number | null {
  return snapshot?.unlimited === true && snapshot.has_quota === false
    ? 100
    : usedPercentFromSnapshot(snapshot)
}

function toBucket(
  name: string,
  usedPercent: number | null,
  resetsAt: number | null
): RateLimitBucket | null {
  if (usedPercent === null) {
    return null
  }
  return {
    name,
    usedPercent,
    windowMinutes: MONTHLY_WINDOW_MINUTES,
    resetsAt,
    resetDescription: null
  }
}

export function mapCopilotUserToRateLimits(args: {
  response: CopilotUserResponse
  login: string
  host: string
  credentialSource: 'gh-cli' | 'cli-cache'
  updatedAt?: number
}): ProviderRateLimits {
  const { response, login, host, credentialSource } = args
  const resetsAt = parseCopilotResetAt(response)
  const snapshots = response.quota_snapshots
  const buckets: RateLimitBucket[] = []

  const aic = toBucket(
    COPILOT_AIC_BUCKET_NAME,
    aicUsedPercentFromSnapshot(snapshots?.premium_interactions),
    resetsAt
  )
  if (aic) {
    buckets.push(aic)
  }
  const chat = toBucket(
    COPILOT_CHAT_BUCKET_NAME,
    usedPercentFromSnapshot(snapshots?.chat) ??
      usedPercentFromSnapshot({
        entitlement: response.monthly_quotas?.chat,
        remaining: response.limited_user_quotas?.chat
      }),
    resetsAt
  )
  if (chat) {
    buckets.push(chat)
  }
  const completions = toBucket(
    COPILOT_COMPLETIONS_BUCKET_NAME,
    usedPercentFromSnapshot(snapshots?.completions) ??
      usedPercentFromSnapshot({
        entitlement: response.monthly_quotas?.completions,
        remaining: response.limited_user_quotas?.completions
      }),
    resetsAt
  )
  if (completions) {
    buckets.push(completions)
  }

  return {
    provider: 'copilot',
    session: null,
    weekly: null,
    monthly: null,
    buckets,
    planType: formatCopilotPlanType(response),
    updatedAt: args.updatedAt ?? Date.now(),
    error: buckets.length === 0 ? 'Copilot returned no quota allowance for this account.' : null,
    status: buckets.length === 0 ? 'unavailable' : 'ok',
    usageMetadata: {
      source: 'cli',
      lastSuccessfulSource: buckets.length > 0 ? 'cli' : undefined,
      credentialSource,
      authProvenance: `${host}:${login.toLowerCase()}`,
      account: { id: login, email: null }
    }
  }
}
