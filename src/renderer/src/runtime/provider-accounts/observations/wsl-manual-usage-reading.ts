import { translate } from '@/i18n/i18n'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { withoutResetWindows } from '../../../../../shared/agent-usage/rate-limits/without-reset-windows'
import type {
  AttributedProviderUsage,
  HeldTargetUsageLogins,
  ProviderRateLimits,
  TargetUsageReadProvider
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isSystemDefaultUsageProvider } from '#shared/agent-usage/rate-limits/system-default-usage-provider'
import type { WslProviderUsageEntry } from './wsl-owner-usage-store'
import { isStoppedWslUsage, usageKeptWhileStopped } from './wsl-stopped-usage-reading'

/** The login a manual reading was taken for; a null key was unreadable then and is still to be learned. */
export type ManualUsageLogin = { key: string | null } | 'replaced'

type ManualUsage = { reading: ProviderRateLimits; manualLogin: ManualUsageLogin }

/** The manual reading minus windows that have since reset, while its login is still in the distro. */
function heldManualReading(
  entry: WslProviderUsageEntry | undefined,
  now: number
): { reading: ProviderRateLimits; login: { key: string | null } } | null {
  const reading = entry?.usage.kind === 'read' ? entry.usage.reading : null
  if (!entry?.manualLogin || entry.manualLogin === 'replaced' || reading?.status !== 'ok') {
    return null
  }
  const current = withoutResetWindows(reading, now)
  return current === reading || hasUsageData(current)
    ? { reading: current, login: entry.manualLogin }
    : null
}

/** What a read leaves on screen: its own reading, or the manual one an automatic policy skip keeps. */
export function usageAfterRead(
  provider: TargetUsageReadProvider,
  entry: WslProviderUsageEntry | undefined,
  read: AttributedProviderUsage,
  { force, heldLoginChecked }: { force: boolean; heldLoginChecked: boolean },
  now: number
): { reading: ProviderRateLimits | null; manualLogin?: ManualUsageLogin } {
  if (read.reading && isStoppedWslUsage(read.reading)) {
    const held = read.automaticUsageOff ? heldManualReading(entry, now) : null
    if (held) {
      return { reading: held.reading, manualLogin: held.login }
    }
    const previous = entry?.usage.kind === 'read' ? entry.usage.reading : null
    // Only Claude has a row without a reading; the others may not be set up in the distro at all.
    const unread = provider === 'claude' ? read.reading : null
    return { reading: usageKeptWhileStopped(previous, read.reading, now) ?? unread }
  }
  if (!read.automaticUsageOff) {
    return { reading: read.reading }
  }
  if (force) {
    return { reading: read.reading, manualLogin: { key: read.login ?? null } }
  }
  const kept =
    read.reading === null
      ? manualUsageAfterSkip(provider, entry, heldLoginChecked ? read : null, now)
      : null
  return kept ?? { reading: read.reading }
}

/** What an automatic policy skip leaves in place of a manual reading. */
function manualUsageAfterSkip(
  provider: TargetUsageReadProvider,
  entry: WslProviderUsageEntry | undefined,
  check: Pick<AttributedProviderUsage, 'login' | 'heldLoginChanged'> | null,
  now: number
): ManualUsage | null {
  if (entry?.manualLogin === 'replaced' && entry.usage.kind === 'read' && entry.usage.reading) {
    return { reading: entry.usage.reading, manualLogin: 'replaced' }
  }
  const held = heldManualReading(entry, now)
  if (!held) {
    return null
  }
  return check?.heldLoginChanged
    ? { reading: replacedLoginReading(provider, now), manualLogin: 'replaced' }
    : { reading: held.reading, manualLogin: { key: held.login.key ?? check?.login ?? null } }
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
    const manual = heldManualReading(entries.get(key), now)
    if (!isSystemDefaultUsageProvider(provider) && manual) {
      held[provider] = manual.login.key
    }
  }
  return Object.keys(held).length > 0 ? held : null
}
