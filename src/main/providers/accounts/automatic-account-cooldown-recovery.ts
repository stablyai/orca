import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import type {
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  AutomaticAccountSwitchProvider,
  AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'
import { agyCooldownKey, type AgyQuotaGroup } from '../../antigravity/agy-quota-group'

export const RESET_WINDOW_MATCH_TOLERANCE_MS = 2 * 60_000
const AGY_GROUPS: readonly AgyQuotaGroup[] = ['gemini', '3p', 'all']

const agyBucketMatchesGroup = (b: RateLimitBucket, g: AgyQuotaGroup): boolean =>
  g === 'all' ||
  (b.id
    ? b.id.startsWith(`${g}-`)
    : g === 'gemini'
      ? /^gemini\b/i.test(b.group ?? '')
      : Boolean(b.group && !/^gemini\b/i.test(b.group)))

const resetOf = (w: RateLimitWindow): number | null =>
  w.resetsAt !== null && Number.isFinite(w.resetsAt) ? w.resetsAt : null

/** Anti-flapping guard: true only when a fresh ok reading proves the exhausted window restarted
 *  (resetsAt moved to a newer window or usage is 0). Never lifts a reported reset for a stale <100% reading. */
export function readingProvesWindowReset(
  windows: readonly (RateLimitWindow | null | undefined)[],
  cooldownUntil: number,
  now: number
): boolean {
  if (!Number.isFinite(cooldownUntil) || cooldownUntil <= now) {
    return false
  }
  const present = windows.filter((w): w is RateLimitWindow => w != null)
  if (
    !present.length ||
    present.some((w) => w.usedPercent >= 100 && (resetOf(w) === null || w.resetsAt! > now))
  ) {
    return false
  }
  const matching = present.filter((w) => {
    const at = resetOf(w)
    return at !== null && Math.abs(at - cooldownUntil) <= RESET_WINDOW_MATCH_TOLERANCE_MS
  })
  if (matching.length) {
    return matching.every((w) => w.usedPercent === 0)
  }
  const cutoff = cooldownUntil + RESET_WINDOW_MATCH_TOLERANCE_MS
  if (
    present.some((w) => {
      if (w.usedPercent <= 0) {
        return false
      }
      const at = resetOf(w)
      return at === null || (at > now && at <= cutoff)
    })
  ) {
    return false
  }
  return present.some((w) => {
    if (w.usedPercent === 0) {
      return true
    }
    const at = resetOf(w)
    if (at === null || at <= cutoff) {
      return false
    }
    const durMs = w.windowMinutes * 60_000
    // A daily/weekly/monthly window with non-zero usage must not lift a shorter cooldown.
    if (w.windowMinutes >= 24 * 60 && cooldownUntil - now <= 6 * 60 * 60_000) {
      return false
    }
    return durMs <= 0 || at - cooldownUntil <= durMs
  })
}

export function liftedCooldownKeysFromReading(
  limits: ProviderRateLimits,
  explicitAccountKey: string | null | undefined,
  cooldowns: Readonly<Record<string, number>> | undefined,
  now: number
): string[] {
  const readingAccount = limits.usageMetadata?.readingAccount
  if (
    !cooldowns ||
    limits.status !== 'ok' ||
    limits.error !== null ||
    readingAccount?.runtime === 'wsl'
  ) {
    return []
  }
  if (limits.provider === 'claude' || limits.provider === 'codex') {
    const id = explicitAccountKey !== undefined ? explicitAccountKey : readingAccount?.accountId
    const primary =
      id === undefined ? undefined : (id ?? HOST_SYSTEM_DEFAULT_USAGE_IDS[limits.provider])
    const keys = [
      ...(primary ? [primary] : []),
      ...(limits.provider === 'claude' &&
      limits.usageMetadata?.authProvenance === 'system' &&
      primary !== HOST_SYSTEM_DEFAULT_USAGE_IDS.claude
        ? [HOST_SYSTEM_DEFAULT_USAGE_IDS.claude]
        : [])
    ]
    return keys.filter((key) => {
      const until = cooldowns[key]
      return (
        until !== undefined &&
        until > now &&
        readingProvesWindowReset([limits.session, limits.weekly, limits.monthly], until, now)
      )
    })
  }
  if (limits.provider === 'antigravity') {
    const id = explicitAccountKey ?? limits.usageMetadata?.account?.id
    if (!id || !limits.buckets?.length) {
      return []
    }
    return AGY_GROUPS.flatMap((group) => {
      const key = agyCooldownKey(id, group)
      const until = cooldowns[key]
      return until &&
        until > now &&
        readingProvesWindowReset(
          limits.buckets!.filter((b) => agyBucketMatchesGroup(b, group)),
          until,
          now
        )
        ? [key]
        : []
    })
  }
  return []
}

export function clearProviderCooldownKeys(
  settings: Pick<AutomaticAccountSwitchSettings, 'accountCooldowns'>,
  provider: AutomaticAccountSwitchProvider,
  keys: readonly string[]
): Pick<AutomaticAccountSwitchSettings, 'accountCooldowns'> | null {
  const existing = settings.accountCooldowns?.[provider]
  if (!existing || !keys.length) {
    return null
  }
  const remove = new Set(keys)
  const kept = Object.entries(existing).filter(([k]) => !remove.has(k))
  return kept.length < Object.keys(existing).length
    ? { accountCooldowns: { ...settings.accountCooldowns, [provider]: Object.fromEntries(kept) } }
    : null
}

export const pruneExpiredProviderCooldowns = (
  settings: Pick<AutomaticAccountSwitchSettings, 'accountCooldowns'>,
  provider: AutomaticAccountSwitchProvider,
  now: number
): Pick<AutomaticAccountSwitchSettings, 'accountCooldowns'> | null =>
  clearProviderCooldownKeys(
    settings,
    provider,
    Object.entries(settings.accountCooldowns?.[provider] ?? {})
      .filter(([, until]) => !Number.isFinite(until) || until <= now)
      .map(([k]) => k)
  )

export const agyAccountCooldownKeys = (accountId: string): readonly string[] =>
  AGY_GROUPS.map((group) => agyCooldownKey(accountId, group))
