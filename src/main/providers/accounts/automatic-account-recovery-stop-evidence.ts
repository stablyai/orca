import { decodeAccountCooldownKey } from '../../../shared/agent-accounts/account-cooldown-codec'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AutomaticAccountSwitchSettings } from '../../../shared/settings/host-owned-settings'

export type RecoveryCooldownSettings = Pick<
  AutomaticAccountSwitchSettings,
  'accountCooldowns' | 'accountFallbackCooldowns'
>
export type RecoveryProvider = 'claude' | 'codex'
type StopMark = { bucket: string; until: number; fallback: boolean }
type StopTarget = { window: 'session' | 'weekly' | 'monthly' | 'fableWeekly'; drop: number }

function marksForPayer(
  provider: RecoveryProvider,
  accountId: string | null,
  settings: RecoveryCooldownSettings
): StopMark[] {
  const marks: StopMark[] = []
  const sources: readonly [Readonly<Record<string, number>> | undefined, boolean][] = [
    [settings.accountCooldowns?.[provider], false],
    [settings.accountFallbackCooldowns?.[provider], true]
  ]
  for (const [map, fallback] of sources) {
    for (const [key, until] of Object.entries(map ?? {})) {
      if (typeof until !== 'number' || !Number.isFinite(until)) {
        continue
      }
      const decoded = decodeAccountCooldownKey(provider, key)
      if (!decoded) {
        continue
      }
      const matches =
        accountId === null
          ? decoded.payer.kind === 'system'
          : decoded.payer.kind === 'managed' && decoded.payer.id === accountId
      if (matches) {
        marks.push({ bucket: decoded.bucket, until, fallback })
      }
    }
  }
  return marks
}

export function cooldownMarksFor(
  provider: RecoveryProvider,
  accountId: string | null,
  settings: RecoveryCooldownSettings
): number[] {
  return marksForPayer(provider, accountId, settings).map((mark) => mark.until)
}

export function stopMarksFor(
  provider: RecoveryProvider,
  accountId: string | null,
  settings: RecoveryCooldownSettings,
  covered = false
): StopMark[] {
  const own = marksForPayer(provider, accountId, settings)
  return covered && accountId !== null ? [...own, ...marksForPayer(provider, null, settings)] : own
}

function stopTargets(provider: RecoveryProvider, bucket: string): StopTarget[] {
  if (provider === 'claude') {
    switch (bucket) {
      case 'c.5h':
        return [{ window: 'session', drop: 10 }]
      case 'c.7d':
      case 'c.ordinaryWeekly':
        return [{ window: 'weekly', drop: 5 }]
      case 'c.fableWeekly':
        return [{ window: 'fableWeekly', drop: 5 }]
      case 'c.credits':
        return []
      default:
        return [
          { window: 'session', drop: 10 },
          { window: 'weekly', drop: 5 }
        ]
    }
  }
  switch (bucket) {
    case 'x.w.300':
      return [{ window: 'session', drop: 10 }]
    case 'x.w.10080':
      return [{ window: 'weekly', drop: 5 }]
    case 'x.w.43200':
      return [{ window: 'monthly', drop: 5 }]
    case 'x.credits':
      return []
    default:
      return [
        { window: 'session', drop: 10 },
        { window: 'weekly', drop: 5 }
      ]
  }
}

export function stopMarksCleared(
  provider: RecoveryProvider,
  reading: ProviderRateLimits,
  marks: readonly StopMark[]
): boolean {
  for (const mark of marks) {
    for (const target of stopTargets(provider, mark.bucket)) {
      const window = reading[target.window]
      if (!window) {
        continue
      }
      const reset =
        typeof window.resetsAt === 'number' && Number.isFinite(window.resetsAt)
          ? window.resetsAt
          : null
      if (!mark.fallback && reset !== null && reset > mark.until) {
        continue
      }
      if (window.usedPercent <= 100 - target.drop) {
        continue
      }
      return false
    }
  }
  return true
}
