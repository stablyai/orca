import { formatWindowLabel } from '../../../../src/shared/agent-usage/rate-limits/rate-limit-window-label'
import {
  getUsageWindowSections,
  hasUsageData,
  WEEKLY_WINDOW_MINUTES,
  type UsageWindowSection
} from '../../../../src/shared/agent-usage/display/usage-provider-windows'
import {
  createPoolGroupLabelIndex,
  formatPoolLabel,
  isGroupedUsagePool,
  type PoolGroupLabelIndex
} from '../../../../src/shared/agent-usage/display/grouped-usage-pool'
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

/** Resolve the ordered usage bars desktop shows for a provider, shared by Accounts and Home Usage. */
export function resolveUsageWindowRows(
  limits: ProviderRateLimits | null,
  t: Translate,
  options: { showEmptyWindows?: boolean } = {}
): UsageWindowRow[] {
  const showEmptyWindows = options.showEmptyWindows === true && (!limits || !hasUsageData(limits))
  const poolLabels = createPoolGroupLabelIndex(limits?.buckets ?? [])
  const allSections = limits ? getUsageWindowSections(limits) : EMPTY_SECTIONS
  const populatedSections = allSections.filter((section) => section.window !== null)
  // Prefer a reported prepaid balance over empty placeholder bars (e.g. balance-only Claude relays).
  if (populatedSections.length === 0 && limits?.prepaidBalance) {
    return []
  }
  const sections = showEmptyWindows ? allSections : populatedSections
  // Pool names can repeat when a provider leaves a window unnamed, so count each name's occurrences.
  const seen = new Map<string, number>()
  return sections.map((section) => {
    const name = section.kind === 'bucket' ? `bucket:${section.name}` : section.kind
    const occurrence = seen.get(name) ?? 0
    seen.set(name, occurrence + 1)
    return {
      key: `${name}:${occurrence}`,
      label: getWindowLabel(section, poolLabels, t),
      window: section.window,
      wide: section.kind === 'bucket'
    }
  })
}
