import type {
  ProviderRateLimits,
  UsageRateLimitMetadata
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  cursorPlanSharesGrokQuota,
  sharedGrokWeekResetAt
} from '../../../shared/agent-usage/display/grok-cursor-usage-dedupe'

// Weak keys keep the subject-bound email local to the lifetime of the exact reading.
const emails = new WeakMap<UsageRateLimitMetadata, string>()

export function hasUnifiedGrokBilling(
  ...sources: { isUnifiedBillingUser?: boolean }[]
): boolean | undefined {
  const flags = sources
    .map((source) => source.isUnifiedBillingUser)
    .filter((flag) => flag !== undefined)
  return flags.length ? flags.every((flag) => flag === true) : undefined
}

export function bindUsageEmail(
  metadata: UsageRateLimitMetadata,
  email: string | null | undefined
): UsageRateLimitMetadata {
  const normalized = email?.trim().toLowerCase()
  if (normalized?.includes('@')) {
    emails.set(metadata, normalized)
  }
  return metadata
}

export function successfulUsageMetadata(
  metadata: UsageRateLimitMetadata = {}
): UsageRateLimitMetadata {
  const next = {
    ...metadata,
    lastSuccessfulSource: metadata.source ?? metadata.lastSuccessfulSource
  }
  const email = emails.get(metadata)
  if (email) {
    emails.set(next, email)
  }
  return next
}

export function cursorWithSharedGrokPlan(
  grok: ProviderRateLimits | null,
  cursor: ProviderRateLimits | null
): ProviderRateLimits | null {
  if (
    grok?.status !== 'ok' ||
    grok.usageMetadata?.isUnifiedBillingUser !== true ||
    cursor?.status !== 'ok' ||
    !cursor.usageMetadata ||
    !cursorPlanSharesGrokQuota(cursor.planType) ||
    sharedGrokWeekResetAt(grok.weekly, cursor.buckets) === null
  ) {
    return cursor
  }
  const email = emails.get(grok.usageMetadata)
  return email && email === emails.get(cursor.usageMetadata)
    ? { ...cursor, usageMetadata: { ...cursor.usageMetadata, sharedGrokPlan: true } }
    : cursor
}
