import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { withoutResetWindows } from '../../../../../shared/agent-usage/rate-limits/without-reset-windows'
import type {
  HeldTargetUsageLogins,
  ProviderRateLimits,
  TargetUsageReadProvider
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { WslProviderUsageEntry } from './wsl-owner-usage-store'

/** The manual reading an automatic policy skip leaves in place, minus windows that have since reset. */
export function manualReadingKeptOnSkip(
  entry: WslProviderUsageEntry | undefined,
  now: number
): ProviderRateLimits | null {
  const reading = entry?.manualLogin && entry.usage.kind === 'read' ? entry.usage.reading : null
  if (reading?.status !== 'ok') {
    return null
  }
  const current = withoutResetWindows(reading, now)
  return current === reading || hasUsageData(current) ? current : null
}

/** The logins main must still find in the distro for these kept readings to stay. */
export function manualLoginsHeld(
  due: ReadonlyMap<TargetUsageReadProvider, string>,
  entries: ReadonlyMap<string, WslProviderUsageEntry>,
  now: number
): HeldTargetUsageLogins | null {
  const held: HeldTargetUsageLogins = {}
  for (const [provider, key] of due) {
    const entry = entries.get(key)
    if (provider !== 'copilot' && manualReadingKeptOnSkip(entry, now)) {
      held[provider] = entry?.manualLogin
    }
  }
  return Object.keys(held).length > 0 ? held : null
}
