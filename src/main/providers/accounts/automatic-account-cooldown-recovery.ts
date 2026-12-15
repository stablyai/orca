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

const agyBucketMatches = (b: RateLimitBucket, g: AgyQuotaGroup): boolean =>
  g === 'all' ||
  (b.id
    ? b.id.startsWith(`${g}-`)
    : g === 'gemini'
      ? /^gemini\b/i.test(b.group ?? '')
      : Boolean(b.group && !/^gemini\b/i.test(b.group)))

const resetOf = (w: RateLimitWindow) =>
  w.resetsAt !== null && Number.isFinite(w.resetsAt) ? w.resetsAt : null

/** Anti-flapping guard: true only when a fresh ok reading proves the exhausted window restarted. */
export function readingProvesWindowReset(
  windows: readonly (RateLimitWindow | null | undefined)[],
  cooldownUntil: number,
  now: number
): boolean {
  const present = windows.filter((w): w is RateLimitWindow => w != null)
  if (
    !Number.isFinite(cooldownUntil) ||
    cooldownUntil <= now ||
    !present.length ||
    present.some((w) => w.usedPercent >= 100 && (resetOf(w) === null || w.resetsAt! > now))
  ) {
    return false
  }
  const tol = RESET_WINDOW_MATCH_TOLERANCE_MS
  const matching = present.filter((w) => Math.abs((resetOf(w) ?? -Infinity) - cooldownUntil) <= tol)
  if (matching.length) {
    return matching.every((w) => w.usedPercent === 0)
  }
  const cutoff = cooldownUntil + tol
  if (
    present.some(
      (w) =>
        w.usedPercent > 0 &&
        ((resetOf(w) ?? 0) === 0 || (resetOf(w)! > now && resetOf(w)! <= cutoff))
    )
  ) {
    return false
  }
  return present.some((w) => {
    const at = resetOf(w)
    const durMs = w.windowMinutes * 60_000
    return (
      w.usedPercent === 0 ||
      (at !== null &&
        at > cutoff &&
        !(w.windowMinutes >= 1440 && cooldownUntil - now <= 21_600_000) &&
        (durMs <= 0 || at - cooldownUntil <= durMs))
    )
  })
}

export function liftedCooldownKeysFromReading(
  limits: ProviderRateLimits,
  explicitKey: string | null | undefined,
  cooldowns: Readonly<Record<string, number>> | undefined,
  now: number
): string[] {
  const ra = limits.usageMetadata?.readingAccount
  if (!cooldowns || limits.status !== 'ok' || limits.error !== null || ra?.runtime === 'wsl') {
    return []
  }
  if (limits.provider === 'claude' || limits.provider === 'codex') {
    const id = explicitKey !== undefined ? explicitKey : ra?.accountId
    const primary =
      id === undefined ? undefined : (id ?? HOST_SYSTEM_DEFAULT_USAGE_IDS[limits.provider])
    const sys = HOST_SYSTEM_DEFAULT_USAGE_IDS.claude
    const keys = [
      ...(primary ? [primary] : []),
      ...(limits.provider === 'claude' &&
      limits.usageMetadata?.authProvenance === 'system' &&
      primary !== sys
        ? [sys]
        : [])
    ]
    return keys.filter(
      (k) =>
        (cooldowns[k] ?? 0) > now &&
        readingProvesWindowReset(
          [limits.session, limits.weekly, limits.monthly],
          cooldowns[k]!,
          now
        )
    )
  }
  const agyId =
    limits.provider === 'antigravity'
      ? (explicitKey ?? limits.usageMetadata?.account?.id)
      : undefined
  if (!agyId || !limits.buckets?.length) {
    return []
  }
  return AGY_GROUPS.flatMap((g) => {
    const k = agyCooldownKey(agyId, g)
    const u = cooldowns[k] ?? 0
    return u > now &&
      readingProvesWindowReset(
        limits.buckets!.filter((b) => agyBucketMatches(b, g)),
        u,
        now
      )
      ? [k]
      : []
  })
}

export const clearProviderCooldownKeys = (
  settings: Pick<AutomaticAccountSwitchSettings, 'accountCooldowns'>,
  provider: AutomaticAccountSwitchProvider,
  keys: readonly string[]
): Pick<AutomaticAccountSwitchSettings, 'accountCooldowns'> | null => {
  const existing = settings.accountCooldowns?.[provider]
  const remove = new Set(keys)
  const kept =
    existing && keys.length ? Object.entries(existing).filter(([k]) => !remove.has(k)) : null
  return kept && kept.length < Object.keys(existing!).length
    ? { accountCooldowns: { ...settings.accountCooldowns, [provider]: Object.fromEntries(kept) } }
    : null
}

export const agyAccountCooldownKeys = (id: string) => AGY_GROUPS.map((g) => agyCooldownKey(id, g))
