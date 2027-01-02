import type { Translate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'
import {
  formatRateLimitWindowChipLabel,
  formatWindowLabel
} from './rate-limit-window-localized-label'
import {
  CURSOR_MODELS_BUCKET_NAME,
  formatCursorUsageBucketLabel
} from '../../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import { COPILOT_AIC_BUCKET_NAME } from '../../../../../shared/agent-usage/rate-limits/copilot-usage-buckets'
import { isAntigravitySecondaryBucket } from '../../../../../shared/agent-usage/rate-limits/antigravity-usage-buckets'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { clampUsedPercent } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { validResetAt } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import {
  isGroupedUsagePool,
  type PoolGroupLabelIndex
} from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import {
  getUsageWindowSections,
  hasUsageData
} from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { getWindowSections } from './provider-usage-labels'
import { formatPoolRosterLabel, formatShortPoolWindowName } from './usage-pool-label'

/** Used % at which a row flags its other pool or model limit. Visibility, not color. */
const NEARLY_SPENT_PERCENT = 90

export type UsageSection = { label: string; window: RateLimitWindow }

// Drop null and missing windows from partial/rehydrated snapshots before reading percentages.
export function usedSections(p: ProviderRateLimits, t?: Translate): UsageSection[] {
  return getWindowSections(p, t).filter(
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

function primarySections(p: ProviderRateLimits, t?: Translate): UsageSection[] {
  return usedSections(p, t).filter((s) => !isScopedUsageWindow(p, s.window))
}

/** Highest primary consumption for sorting; -1 when only scoped windows were read. */
function providerPrimaryMaxUsed(p: ProviderRateLimits, _t?: Translate): number {
  let max = -1
  for (const section of getUsageWindowSections(p)) {
    if (section.window && !isScopedUsageWindow(p, section.window)) {
      max = Math.max(max, clampUsedPercent(section.window.usedPercent))
    }
  }
  return max
}

function providerRosterSortRank(p: ProviderRateLimits): number {
  const maxUsed = providerPrimaryMaxUsed(p)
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
  providers: readonly ProviderRateLimits[]
): ProviderRateLimits[] {
  const ranks = new Map(providers.map((provider) => [provider, providerRosterSortRank(provider)]))
  return [...providers].sort((a, b) => (ranks.get(b) ?? -3) - (ranks.get(a) ?? -3))
}

type ShortUsageLabelContext = {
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
  if (isGroupedUsagePool(section.window)) {
    return formatPoolRosterLabel(section.window, poolContext?.poolLabels ?? p.buckets ?? [], t)
  }
  if (
    poolContext?.bucketNames
      ? poolContext.bucketNames.has(section.label)
      : p.buckets?.some((b) => b.name === section.label)
  ) {
    return formatCursorUsageBucketLabel(section.label, t ?? translate)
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
 * bar) includes Fable/MCP while providers with a primary pool (Cursor, Copilot, Antigravity,
 * Claude, ZCode) still prefer it in getUsageHeadlineSection.
 */
type UsageHeadlineScope = 'primary' | 'all'

function headlineSections(
  p: ProviderRateLimits,
  t: Translate | undefined,
  scope: UsageHeadlineScope
): UsageSection[] {
  return scope === 'all' ? usedSections(p, t) : primarySections(p, t)
}

function hasReset(window: RateLimitWindow, now: number): boolean {
  const resetAt = validResetAt(window.resetsAt)
  return resetAt !== null && resetAt <= now
}

/** Whether `a` beats `b`: more used, live over reset, or longer spent window on equal resets. */
function ranksAbove(a: RateLimitWindow, b: RateLimitWindow, now: number): boolean {
  const usedA = clampUsedPercent(a.usedPercent)
  const more = usedA - clampUsedPercent(b.usedPercent)
  if (more !== 0) {
    return more > 0
  }
  if (hasReset(b, now) && !hasReset(a, now)) {
    return true
  }
  if (hasReset(a, now) && !hasReset(b, now)) {
    return false
  }
  return (
    usedA >= 100 &&
    validResetAt(a.resetsAt) === validResetAt(b.resetsAt) &&
    a.windowMinutes > b.windowMinutes
  )
}

/** Most-consumed window within the scope; a live one beats an equal one whose reset passed. */
export function getTightestUsageSection(
  p: ProviderRateLimits,
  t?: Translate,
  scope: UsageHeadlineScope = 'primary',
  now: number = Date.now()
): UsageSection | null {
  const sections = headlineSections(p, t, scope)
  if (sections.length === 0) {
    return null
  }
  // Rank by consumption even when the displayed percentage means remaining allowance.
  const tightest = sections.reduce((current, candidate) =>
    ranksAbove(candidate.window, current.window, now) ? candidate : current
  )
  return { ...tightest, label: shortUsageLabel(p, tightest, true, t) }
}

/** Of the spent sections, the one that resets last: its reset frees the pool. */
function getLastSpentSection(sections: readonly UsageSection[], pick: UsageSection): UsageSection {
  let latest = pick
  let latestAt = validResetAt(pick.window.resetsAt)
  for (const section of sections) {
    if (clampUsedPercent(section.window.usedPercent) < 100) {
      continue
    }
    const at = validResetAt(section.window.resetsAt)
    const later = at !== null && (latestAt === null || at > latestAt)
    const sameAndLonger =
      at === latestAt && section.window.windowMinutes > latest.window.windowMinutes
    if (later || sameAndLonger) {
      latest = section
      latestAt = at
    }
  }
  return latest
}

/** When several primary limits are spent, name the one whose reset frees the account. */
export function getAccountUsageWindow(
  p: ProviderRateLimits,
  t?: Translate
): RateLimitWindow | null {
  const headline = getTightestUsageSection(p, t)
  if (!headline || clampUsedPercent(headline.window.usedPercent) < 100) {
    return headline?.window ?? null
  }
  return getLastSpentSection(primarySections(p, t), headline).window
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
  if (
    (p.provider === 'antigravity' || p.provider === 'claude' || p.provider === 'zcode') &&
    scope === 'all'
  ) {
    const primary = getTightestUsageSection(p, t, 'primary')
    if (primary) {
      return primary
    }
  }
  return getTightestUsageSection(p, t, scope)
}

/** The headline's limit and the most-used other main limit, in the provider's own order. */
export function getHeadlineLimits(
  p: ProviderRateLimits,
  headline: RateLimitWindow,
  t?: Translate,
  now: number = Date.now()
): UsageSection[] {
  const others = primarySections(p, t).filter(({ window }) => window !== headline)
  const other = others.reduce<UsageSection | null>(
    (top, section) => (!top || ranksAbove(section.window, top.window, now) ? section : top),
    null
  )
  return usedSections(p, t).filter(({ window }) => window === headline || window === other?.window)
}

/** Short length ("5h", "wk") naming a headline's window; null when its own name already tells it apart. */
export function formatHeadlineWindowLabel(
  p: ProviderRateLimits,
  window: RateLimitWindow,
  t?: Translate
): string | null {
  if (isGroupedUsagePool(window)) {
    return formatShortPoolWindowName(window, t) || null
  }
  const isNamed =
    isScopedUsageWindow(p, window) || (p.buckets?.some((bucket) => bucket === window) ?? false)
  return isNamed || window.windowMinutes <= 0 ? null : formatWindowLabel(window.windowMinutes)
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
  const mostUsed = scoped.reduce((a, b) =>
    clampUsedPercent(b.window.usedPercent) > clampUsedPercent(a.window.usedPercent) ? b : a
  )
  const top =
    clampUsedPercent(mostUsed.window.usedPercent) < 100
      ? mostUsed
      : getLastSpentSection(scoped, mostUsed)
  return { ...top, label: shortUsageLabel(p, top, false, t) }
}

/** The most-used scoped window once it is nearly spent, so the roster can flag it beside the headline. */
export function getUrgentScopedSection(p: ProviderRateLimits, t?: Translate): UsageSection | null {
  return getTopScopedSection(p, t, NEARLY_SPENT_PERCENT)
}

/** The other pool or model limit a row flags beside its headline once one of them is nearly spent. */
export function getFlaggedScopedSection(
  p: ProviderRateLimits,
  headline: UsageSection,
  t?: Translate
): UsageSection | null {
  if (clampUsedPercent(headline.window.usedPercent) < NEARLY_SPENT_PERCENT) {
    return getUrgentScopedSection(p, t)
  }
  // Why: other providers keep the reset beside a nearly spent headline.
  return p.provider === 'antigravity' ? getTopScopedSection(p, t) : null
}
