import { formatWindowLabel } from '../../../../src/shared/agent-usage/rate-limits/rate-limit-window-label'
import {
  getUsageWindowSections,
  hasWindowsOrPrepaidBalance,
  WEEKLY_WINDOW_MINUTES,
  type UsageWindowSection
} from '../../../../src/shared/agent-usage/display/usage-provider-windows'
import {
  createPoolGroupLabelIndex,
  formatPoolLabel,
  isGroupedUsagePool,
  type PoolGroupLabelIndex
} from '../../../../src/shared/agent-usage/display/grouped-usage-pool'
import { getLastResetWindow } from '../../../../src/shared/agent-usage/display/last-reset-window'
import { withoutResetWindows } from '../../../../src/shared/agent-usage/rate-limits/without-reset-windows'
import type { ProviderRateLimits, RateLimitWindow } from '../accounts-snapshot'
import type { Translate } from '../../i18n/mobile-i18n'

const SESSION_WINDOW_MINUTES = 300
const MONTHLY_WINDOW_MINUTES = 43_200

const EMPTY_SECTIONS: UsageWindowSection[] = [
  { kind: 'session', window: null },
  { kind: 'weekly', window: null }
]

export type UsageWindowRow = {
  key: string
  label: string
  window: RateLimitWindow | null
  /** Set on the one row that stands in once every limit has reset: when this one did. */
  resetAt: number | null
  wide: boolean
}

function formatWindowLength(minutes: number, t: Translate): string {
  if (minutes === SESSION_WINDOW_MINUTES) {
    return t('accounts.screen.sessionWindow', '5h')
  }
  if (minutes === WEEKLY_WINDOW_MINUTES) {
    return t('accounts.screen.weeklyWindow', '7d')
  }
  return formatWindowLabel(minutes)
}

function fallbackWindowMinutes(kind: Exclude<UsageWindowSection['kind'], 'bucket'>): number {
  if (kind === 'session') {
    return SESSION_WINDOW_MINUTES
  }
  if (kind === 'monthly' || kind === 'plan') {
    return MONTHLY_WINDOW_MINUTES
  }
  return WEEKLY_WINDOW_MINUTES
}

// The desktop roster's labels, except 5h and 7d use mobile's translated copy (desktop shows 7d as "wk").
function getWindowLabel(
  section: UsageWindowSection,
  poolLabels: PoolGroupLabelIndex,
  t: Translate
): string {
  if (section.kind === 'bucket') {
    return isGroupedUsagePool(section.window)
      ? formatPoolLabel(section.window, poolLabels, (minutes) => formatWindowLength(minutes, t))
      : section.name
  }
  if (section.kind === 'fableWeekly') {
    return t('accounts.screen.fableWindow', 'Fable')
  }
  if (section.kind === 'mcp') {
    return t('accounts.screen.mcpWindow', 'MCP')
  }
  const minutes = section.window?.windowMinutes
  return formatWindowLength(
    minutes && minutes > 0 ? minutes : fallbackWindowMinutes(section.kind),
    t
  )
}

/** The usage bars desktop shows for a provider at `now`, in order, shared by Accounts and Home Usage. */
export function resolveUsageWindowRows(
  observed: ProviderRateLimits | null,
  now: number,
  t: Translate,
  options: { showEmptyWindows?: boolean } = {}
): UsageWindowRow[] {
  const current = observed && withoutResetWindows(observed, now)
  const lastReset =
    observed && current && !hasWindowsOrPrepaidBalance(current)
      ? // The phone shows no spend that could stand in for the reset.
        getLastResetWindow({ ...observed, extraUsage: null }, now)
      : null
  const limits = lastReset ? observed : current
  const showEmptyWindows =
    options.showEmptyWindows === true && (!limits || !hasWindowsOrPrepaidBalance(limits))
  const poolLabels = createPoolGroupLabelIndex(limits?.buckets ?? [])
  const sections = (limits ? getUsageWindowSections(limits) : EMPTY_SECTIONS).filter(
    (section) =>
      showEmptyWindows || (lastReset ? section.window === lastReset : section.window !== null)
  )
  // Pool names can repeat when a provider leaves a window unnamed, so count each name's occurrences.
  const seen = new Map<string, number>()
  return sections.map((section) => {
    const name = section.kind === 'bucket' ? `bucket:${section.name}` : section.kind
    const occurrence = seen.get(name) ?? 0
    seen.set(name, occurrence + 1)
    return {
      key: `${name}:${occurrence}`,
      label: getWindowLabel(section, poolLabels, t),
      window: lastReset ? null : section.window,
      resetAt: lastReset?.resetsAt ?? null,
      wide: section.kind === 'bucket'
    }
  })
}
