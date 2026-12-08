import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  formatRateLimitWindowChipLabel,
  formatWindowLabel
} from './rate-limit-window-localized-label'
import { CURSOR_MODELS_BUCKET_NAME } from '../../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import { COPILOT_AIC_BUCKET_NAME } from '../../../../../shared/agent-usage/rate-limits/copilot-usage-buckets'
import { isAntigravitySecondaryBucket } from '../../../../../shared/agent-usage/rate-limits/antigravity-usage-buckets'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { clampUsedPercent } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import {
  isGroupedUsagePool,
  type PoolGroupLabelIndex
} from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import {
  getUsageWindowSections,
  hasUsageData,
  WEEKLY_WINDOW_MINUTES
} from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { getWindowSections } from './usage-window-sections'
import { USAGE_URGENT_PERCENT } from './usage-health-tone'
import { formatPoolRosterLabel } from './usage-pool-label'

export type UsageSection = { label: string; window: RateLimitWindow }

// Drop null and missing windows from partial/rehydrated snapshots before reading percentages.
export function usedSections(
  p: ProviderRateLimits,
  t?: Translate,
  details = false
): UsageSection[] {
  return getWindowSections(p, t, details).filter(
    (s): s is UsageSection => s.window !== null && s.window !== undefined
  )
}

/** Windows that limit one model or tool (Fable, ZCode MCP, Antigravity 3P), never the provider's primary pool. */
export function isScopedUsageWindow(p: ProviderRateLimits, window: RateLimitWindow): boolean {
  return (
    window === p.fableWeekly ||
    (p.provider === 'zcode' && window === p.monthly) ||
    (p.provider === 'antigravity' && isAntigravitySecondaryBucket(p.buckets, window))
  )
}

export function primarySections(p: ProviderRateLimits, t?: Translate): UsageSection[] {
  return usedSections(p, t).filter((s) => !isScopedUsageWindow(p, s.window))
}

/** Highest primary consumption for sorting; -1 when only scoped windows were read. */
export function providerPrimaryMaxUsed(p: ProviderRateLimits, _t?: Translate): number {
  let max = -1
  for (const section of getUsageWindowSections(p)) {
    if (section.window && !isScopedUsageWindow(p, section.window)) {
      max = Math.max(max, clampUsedPercent(section.window.usedPercent))
    }
  }
  return max
}

export type WeeklyUsageSection = UsageSection & { scoped?: true }

export function getPreferredWeeklySection(
  p: ProviderRateLimits | null,
  preferWeekly: boolean,
  t: Translate = translate
): WeeklyUsageSection | null {
  if (!preferWeekly || !p || p.status === 'idle' || p.status === 'unavailable') {
    return null
  }
  const weeklyLabel = t('auto.components.status.bar.tooltip.252c096536', 'Weekly')
  const isWeekly = (w: RateLimitWindow | null | undefined): w is RateLimitWindow =>
    !!w &&
    !w.durationEstimated &&
    Math.abs(w.windowMinutes - WEEKLY_WINDOW_MINUTES) <= (p.provider === 'codex' ? 1 : 0)

  // Cursor's plan total follows its billing cycle. Antigravity and MiniMax project a model into weekly.
  const account = p.provider === 'cursor' ? p.monthly : p.weekly
  if (p.provider !== 'antigravity' && p.provider !== 'minimax' && isWeekly(account)) {
    return { label: weeklyLabel, window: account }
  }

  const pools = [...(p.buckets ?? []), ...(p.weeklyBuckets ?? [])].filter(isWeekly)
  if (isWeekly(p.fableWeekly)) {
    pools.push({
      ...p.fableWeekly,
      name: t('auto.components.status.bar.tooltip.a79c64f87e', 'Fable')
    })
  }
  if (p.provider === 'zcode' && isWeekly(p.monthly)) {
    pools.push({ ...p.monthly, name: t('auto.components.status.bar.tooltip.zcode.mcp', 'MCP') })
  }
  let tightest: (typeof pools)[number] | undefined
  for (const pool of pools) {
    if (
      !tightest ||
      pool.usedPercent > tightest.usedPercent ||
      (pool.usedPercent === tightest.usedPercent && pool.name < tightest.name)
    ) {
      tightest = pool
    }
  }
  if (tightest) {
    const label = isGroupedUsagePool(tightest)
      ? formatPoolRosterLabel(tightest, p.buckets ?? [], t)
      : tightest.name
    return { label, window: tightest, scoped: true }
  }
  if ((p.provider === 'antigravity' || p.provider === 'minimax') && isWeekly(p.weekly)) {
    return {
      label: t('auto.components.status.bar.UsageRosterPanel.modelQuota', 'Model quota'),
      window: p.weekly,
      scoped: true
    }
  }
  return null
}

function providerRosterSortRank(p: ProviderRateLimits, preferWeekly: boolean): number {
  const weekly = getPreferredWeeklySection(p, preferWeekly)
  const maxUsed = weekly ? clampUsedPercent(weekly.window.usedPercent) : providerPrimaryMaxUsed(p)
  if (maxUsed >= 0) {
    return maxUsed
  }
  if (hasUsageData(p)) {
    return -1
  }
  return p.usageMetadata?.ownerNotSetUp ? -3 : -2
}

/** Shared worst-first order for both the bottom bar and the Usage popover; non-readings trail at the end. */
export function sortUsageRosterProviders(
  providers: readonly ProviderRateLimits[],
  preferWeekly = false
): ProviderRateLimits[] {
  const ranks = new Map(
    providers.map((provider) => [provider, providerRosterSortRank(provider, preferWeekly)])
  )
  return [...providers].sort((a, b) => (ranks.get(b) ?? -3) - (ranks.get(a) ?? -3))
}

export type ShortUsageLabelContext = {
  poolLabels?: PoolGroupLabelIndex
  bucketNames?: ReadonlySet<string>
}

// Buckets (Gemini Flash/Pro) keep their model name; windows use their duration.
export function shortUsageLabel(
  p: ProviderRateLimits,
  section: UsageSection,
  useRemainingDuration = false,
  t?: Translate,
  poolContext?: ShortUsageLabelContext
): string {
  if (p.weeklyBuckets?.some((bucket) => bucket === section.window)) {
    return section.label
  }
  if (isGroupedUsagePool(section.window)) {
    return formatPoolRosterLabel(section.window, poolContext?.poolLabels ?? p.buckets ?? [], t)
  }
  if (
    poolContext?.bucketNames
      ? poolContext.bucketNames.has(section.label)
      : p.buckets?.some((b) => b.name === section.label)
  ) {
    return section.label
  }
  // Distinguish Fable from the other weekly window instead of rendering two wk labels.
  if (section.window === p.fableWeekly) {
    return 'Fable'
  }
  if (p.provider === 'zcode' && section.window === p.monthly) {
    return section.label
  }
  return useRemainingDuration
    ? formatRateLimitWindowChipLabel(section.window, undefined, t)
    : formatWindowLabel(section.window.windowMinutes)
}

/**
 * Which windows a headline may come from. 'primary' (roster, account rows) skips scoped pools
 * (Fable, ZCode MCP, Antigravity 3P) so they never stand in for a primary reading; 'all' (status
 * bar) includes Fable/MCP while providers with a primary pool (Cursor, Copilot, Antigravity) still
 * prefer it in getUsageHeadlineSection.
 */
export type UsageHeadlineScope = 'primary' | 'all'

function headlineSections(
  p: ProviderRateLimits,
  t: Translate | undefined,
  scope: UsageHeadlineScope
): UsageSection[] {
  return scope === 'all' ? usedSections(p, t) : primarySections(p, t)
}

/** Most-consumed window within the scope. */
export function getTightestUsageSection(
  p: ProviderRateLimits,
  t?: Translate,
  scope: UsageHeadlineScope = 'primary'
): UsageSection | null {
  const sections = headlineSections(p, t, scope)
  if (sections.length === 0) {
    return null
  }
  // Rank by consumption even when the displayed percentage means remaining allowance.
  const tightest = sections.reduce((current, candidate) =>
    clampUsedPercent(candidate.window.usedPercent) > clampUsedPercent(current.window.usedPercent)
      ? candidate
      : current
  )
  return { ...tightest, label: shortUsageLabel(p, tightest, true, t) }
}

export function getUsageHeadlineSection(
  p: ProviderRateLimits,
  t?: Translate,
  scope: UsageHeadlineScope = 'primary'
): UsageSection | null {
  if (p.provider === 'cursor') {
    const primary = headlineSections(p, t, scope).find(
      (section) => section.label === CURSOR_MODELS_BUCKET_NAME
    )
    if (primary) {
      return { ...primary, label: shortUsageLabel(p, primary, true, t) }
    }
  }
  if (p.provider === 'copilot') {
    const primary = headlineSections(p, t, scope).find(
      (section) => section.label === COPILOT_AIC_BUCKET_NAME
    )
    if (primary) {
      return { ...primary, label: shortUsageLabel(p, primary, true, t) }
    }
  }
  if (p.provider === 'antigravity' && scope === 'all') {
    const primary = getTightestUsageSection(p, t, 'primary')
    if (primary) {
      return primary
    }
  }
  return getTightestUsageSection(p, t, scope)
}

/** The most-used scoped (Fable/MCP) window at or above minUsedPercent, labeled for the roster. */
export function getTopScopedSection(
  p: ProviderRateLimits,
  t?: Translate,
  minUsedPercent = 0
): UsageSection | null {
  const scoped = usedSections(p, t).filter(
    (s) =>
      isScopedUsageWindow(p, s.window) && clampUsedPercent(s.window.usedPercent) >= minUsedPercent
  )
  if (scoped.length === 0) {
    return null
  }
  const top = scoped.reduce((a, b) =>
    clampUsedPercent(b.window.usedPercent) > clampUsedPercent(a.window.usedPercent) ? b : a
  )
  return { ...top, label: shortUsageLabel(p, top, false, t) }
}

/** The most-used scoped window once it is nearly spent, so the roster can flag it beside the headline. */
export function getUrgentScopedSection(p: ProviderRateLimits, t?: Translate): UsageSection | null {
  return getTopScopedSection(p, t, USAGE_URGENT_PERCENT)
}
