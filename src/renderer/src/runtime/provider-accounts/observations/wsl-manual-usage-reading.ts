import { translate } from '@/i18n/i18n'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { withoutResetWindows } from '../../../../../shared/agent-usage/rate-limits/without-reset-windows'
import type {
  HeldTargetUsageLogins,
  ProviderRateLimits,
  TargetUsageReadProvider
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { WslProviderUsageEntry } from './wsl-owner-usage-store'

type ManualUsage = { reading: ProviderRateLimits; login: string | null }

/** The manual reading minus windows that have since reset, while its login is still in the distro. */
function heldManualReading(
  entry: WslProviderUsageEntry | undefined,
  now: number
): { reading: ProviderRateLimits; login: string } | null {
  const reading = entry?.usage.kind === 'read' ? entry.usage.reading : null
  if (!entry?.manualLogin || reading?.status !== 'ok') {
    return null
  }
  const current = withoutResetWindows(reading, now)
  return current === reading || hasUsageData(current)
    ? { reading: current, login: entry.manualLogin }
    : null
}

/** What an automatic policy skip leaves in place of a manual reading. */
export function manualUsageAfterSkip(
  provider: TargetUsageReadProvider,
  entry: WslProviderUsageEntry | undefined,
  loginChanged: boolean,
  now: number
): ManualUsage | null {
  if (entry?.manualLogin === null && entry.usage.kind === 'read' && entry.usage.reading) {
    return { reading: entry.usage.reading, login: null }
  }
  const held = heldManualReading(entry, now)
  return held && loginChanged ? { reading: replacedLoginReading(provider, now), login: null } : held
}

// Why not null: an absent provider leaves the status bar, and Refresh all skips it.
function replacedLoginReading(provider: TargetUsageReadProvider, now: number): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: now,
    error: translate('auto.components.status.bar.tooltip.f8b8dbed85', 'Usage unavailable'),
    status: 'error',
    usageMetadata: { failureKind: 'usage-unavailable' }
  }
}

/** The logins main must still find in the distro for these kept readings to stay. */
export function manualLoginsHeld(
  due: ReadonlyMap<TargetUsageReadProvider, string>,
  entries: ReadonlyMap<string, WslProviderUsageEntry>,
  now: number
): HeldTargetUsageLogins | null {
  const held: HeldTargetUsageLogins = {}
  for (const [provider, key] of due) {
    const login = heldManualReading(entries.get(key), now)?.login
    if (provider !== 'copilot' && login) {
      held[provider] = login
    }
  }
  return Object.keys(held).length > 0 ? held : null
}
