import type { ProviderRateLimits } from '../../agent-usage/rate-limits/rate-limit-types'

export type AgyQuotaGroup = 'gemini' | '3p' | 'all'

export function agyCooldownKey(accountId: string, group: AgyQuotaGroup): string {
  return `${accountId}:${group}`
}

export function isAgyAccountCoolingDown(
  cooldowns: Readonly<Record<string, number>> | undefined,
  accountId: string,
  group: AgyQuotaGroup,
  now: number
): boolean {
  const active = (g: AgyQuotaGroup) => (cooldowns?.[agyCooldownKey(accountId, g)] ?? 0) > now
  return Boolean(
    cooldowns &&
    (active('all') || (group === 'all' ? active('gemini') || active('3p') : active(group)))
  )
}

function agyHasCurrentGroupBucket(
  reading: ProviderRateLimits | null | undefined,
  group: AgyQuotaGroup,
  now: number,
  staleMs: number,
  matchesUsage: (usedPercent: number) => boolean
): boolean {
  return !reading ||
    reading.status !== 'ok' ||
    reading.error !== null ||
    reading.extraUsage?.enabled ||
    now - reading.updatedAt > staleMs ||
    !reading.buckets?.length
    ? false
    : reading.buckets.some((bucket) => {
        const matches =
          group === 'all' ||
          (bucket.id
            ? bucket.id.startsWith(`${group}-`)
            : group === 'gemini'
              ? /^gemini\b/i.test(bucket.group ?? '')
              : Boolean(bucket.group && !/^gemini\b/i.test(bucket.group)))
        return (
          matches &&
          (bucket.resetsAt === null || bucket.resetsAt > now) &&
          matchesUsage(bucket.usedPercent)
        )
      })
}

/** A fresh matching group bucket at 0 remaining vetoes a candidate. */
export function agyReadingVetoesGroup(
  reading: ProviderRateLimits | null | undefined,
  group: AgyQuotaGroup,
  now: number,
  staleMs: number
): boolean {
  return agyHasCurrentGroupBucket(reading, group, now, staleMs, (usedPercent) => usedPercent >= 100)
}

export function agyGroupQuotaKnown(
  reading: ProviderRateLimits | null | undefined,
  group: AgyQuotaGroup,
  now: number,
  staleMs: number
): boolean {
  return agyHasCurrentGroupBucket(reading, group, now, staleMs, (usedPercent) => usedPercent < 100)
}
