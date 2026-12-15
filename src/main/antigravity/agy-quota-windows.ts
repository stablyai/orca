import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AgyQuotaGroup } from './agy-quota-group'

export function agyCooldownKey(accountId: string, group: AgyQuotaGroup): string {
  return `${accountId}:${group}`
}

export function agyGroupSpentUntil(
  reading: ProviderRateLimits | null | undefined,
  group: AgyQuotaGroup,
  now: number,
  staleMs: number
): number | null | undefined {
  if (
    !reading ||
    reading.status !== 'ok' ||
    reading.error !== null ||
    reading.extraUsage?.enabled ||
    now - reading.updatedAt > staleMs ||
    !reading.buckets?.length
  ) {
    return undefined
  }
  let until: number | undefined
  for (const bucket of reading.buckets) {
    const matches =
      group === 'all' ||
      (bucket.id
        ? bucket.id.startsWith(`${group}-`)
        : group === 'gemini'
          ? /^gemini\b/i.test(bucket.group ?? '')
          : Boolean(bucket.group && !/^gemini\b/i.test(bucket.group)))
    if (matches && bucket.usedPercent >= 100) {
      if (bucket.resetsAt === null) {
        return null
      }
      if (bucket.resetsAt > now) {
        until = Math.max(until ?? 0, bucket.resetsAt)
      }
    }
  }
  return until
}

export function agyCooldownUntil(
  cooldowns: Readonly<Record<string, number>> | undefined,
  account: string,
  group: AgyQuotaGroup,
  now: number
) {
  const groups = group === 'all' ? (['all', 'gemini', '3p'] as const) : (['all', group] as const)
  const until = groups.reduce((max, g) => {
    const v = cooldowns?.[agyCooldownKey(account, g)]
    return v !== undefined && Number.isFinite(v) && v > now ? Math.max(max, v) : max
  }, 0)
  return until > 0 ? until : undefined
}
