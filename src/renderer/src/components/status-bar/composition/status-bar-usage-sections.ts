import type {
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { isCursorUsageBucket } from '../../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import { COPILOT_AIC_BUCKET_NAME } from '../../../../../shared/agent-usage/rate-limits/copilot-usage-buckets'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { validResetAt } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import { formatWindowLabel } from '../../../../../shared/agent-usage/rate-limits/rate-limit-window-label'
import { formatCompactResetDuration } from '../usage/rate-limit-window-localized-label'
import {
  formatHeadlineWindowLabel,
  getTightestUsageSection,
  getUsageHeadlineSection,
  isScopedUsageWindow,
  shortUsageLabel
} from '../usage/usage-headline-sections'
import { resolveStatusBarUsageWindow } from '#shared/status-bar/status-bar-usage-window-preference'
import { isGroupedUsagePool } from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { clampUsedPercent } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { USAGE_WARNING_PERCENT } from '../usage/usage-health-tone'
import { overageCarriesTurns } from '../../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'

export type StatusBarUsageSection = {
  key: string
  window: RateLimitWindow
  label: string
  labelFirst?: boolean
  /** The headline's short window name, shown after the Compact number in place of `label`. */
  windowLabel?: string
}

const STATUS_BAR_BUCKET_NAMES = new Set(['Flash', 'Pro', '1.5 Pro'])

function getHeadlineSections(p: ProviderRateLimits, t: Translate): StatusBarUsageSection[] {
  // Why 'all': falls back to scoped windows (Fable, ZCode MCP) when no primary window exists, while preferring primary pools otherwise.
  const headline = getUsageHeadlineSection(p, t, 'all')
  if (!headline) {
    return []
  }
  // Why: named pools read "Cursor Models 64%" in Detailed, so Compact keeps that order.
  const isNamedBucket = p.buckets?.some((bucket) => bucket === headline.window) ?? false
  // Why: percentages of different windows aren't comparable unnamed; reset countdowns stay in the popover.
  const windowLabel = formatHeadlineWindowLabel(p, headline.window, t) ?? undefined
  const isTimeWindow =
    !isNamedBucket &&
    !isScopedUsageWindow(p, headline.window) &&
    [p.session, p.weekly, p.monthly].includes(headline.window)
  return [
    {
      key: 'headline',
      ...headline,
      label: isTimeWindow ? (windowLabel ?? '') : headline.label,
      labelFirst: isNamedBucket && !windowLabel,
      windowLabel
    }
  ]
}

/** Resolves the summary/tightest section for a provider chip, honoring any user-pinned window. */
export function getStatusBarTightestUsageSection(
  p: ProviderRateLimits | null,
  mode: StatusBarUsageMode,
  t: Translate = translate,
  preference?: string
): { label: string; window: RateLimitWindow } | null {
  if (!p) {
    return null
  }
  const pinned = getPinnedUsageSection(p, preference, t, mode)
  if (pinned) {
    return pinned
  }
  return mode === 'compact' || p.provider === 'antigravity' || p.provider === 'claude'
    ? getUsageHeadlineSection(p, t, 'all')
    : getTightestUsageSection(p, t, 'all')
}

/**
 * Renders a user-pinned window as a single section. Returns null for `auto` or when the pinned
 * window/pool is absent from this refresh, so callers fall back to built-in selection.
 */
export function getPinnedUsageSection(
  p: ProviderRateLimits,
  preference: string | null | undefined,
  t: Translate = translate,
  mode: StatusBarUsageMode = 'verbose',
  now?: number
): StatusBarUsageSection | null {
  const resolved = resolveStatusBarUsageWindow(p, preference)
  if (!resolved) {
    return null
  }
  const { window } = resolved
  if (resolved.kind === 'fableWeekly') {
    const label = t('auto.components.status.bar.StatusBar.a79c64f87e', 'Fable')
    return { key: 'pinned:fableWeekly', window, label, windowLabel: label }
  }
  if (resolved.kind === 'bucket') {
    const label = shortUsageLabel(p, { label: resolved.bucketName ?? '', window }, false, t)
    return { key: `pinned:${preference}`, window, label, labelFirst: true, windowLabel: label }
  }
  const windowLabel =
    formatHeadlineWindowLabel(p, window, t) ?? formatWindowLabel(window.windowMinutes)
  const label =
    mode === 'compact' || now === undefined ? windowLabel : formatSectionWindowLabel(window, t, now)
  return { key: `pinned:${preference}`, window, label, labelFirst: false, windowLabel }
}

function formatSectionWindowLabel(window: RateLimitWindow, t: Translate, now: number): string {
  const resetsAt = validResetAt(window.resetsAt)
  return resetsAt == null || resetsAt <= now
    ? formatWindowLabel(window.windowMinutes)
    : formatCompactResetDuration(resetsAt - now, t)
}

// By length when either reset is unknown: an unstarted 5h window can't start inside a spent week.
function lapsesBy(window: RateLimitWindow, blocking: RateLimitWindow): boolean {
  const at = validResetAt(window.resetsAt)
  const until = validResetAt(blocking.resetsAt)
  return at !== null && until !== null
    ? at <= until
    : window.windowMinutes > 0 && window.windowMinutes <= blocking.windowMinutes
}

/** The spent stacked window that frees up last; one with no reset or length can't be placed. */
function getBlockingWindow(
  stacked: readonly RateLimitWindow[],
  now: number
): RateLimitWindow | null {
  let blocking: RateLimitWindow | null = null
  for (const window of stacked) {
    const at = validResetAt(window.resetsAt)
    const stillBlocks = at === null ? window.windowMinutes > 0 : at > now
    if (
      stillBlocks &&
      clampUsedPercent(window.usedPercent) >= 100 &&
      (!blocking || !lapsesBy(window, blocking))
    ) {
      blocking = window
    }
  }
  return blocking
}

// Stacked windows all block once one is spent, so readings that lapse before it frees are moot (#63790).
function dropBlockedWindows<T extends { window: RateLimitWindow }>(
  items: T[],
  blocking: RateLimitWindow | null
): T[] {
  return blocking
    ? items.filter(({ window }) => window === blocking || !lapsesBy(window, blocking))
    : items
}

// Each Antigravity pool's windows stack; pools and ungrouped buckets are independent.
function dropBlockedPoolWindows(buckets: RateLimitBucket[], now: number): RateLimitBucket[] {
  const pools = new Map<string, RateLimitBucket[]>()
  for (const bucket of buckets) {
    if (isGroupedUsagePool(bucket)) {
      pools.set(bucket.group, [...(pools.get(bucket.group) ?? []), bucket])
    }
  }
  const hidden = new Set<RateLimitBucket>()
  for (const pool of pools.values()) {
    const blocking = getBlockingWindow(pool, now)
    if (!blocking) {
      continue
    }
    for (const bucket of pool) {
      if (bucket !== blocking && lapsesBy(bucket, blocking)) {
        hidden.add(bucket)
      }
    }
  }
  return hidden.size > 0 ? buckets.filter((bucket) => !hidden.has(bucket)) : buckets
}

// Overage keeps turns running past a spent window, so nothing blocks then.
function getStackedWindows(p: ProviderRateLimits): RateLimitWindow[] {
  if (overageCarriesTurns(p.extraUsage)) {
    return []
  }
  return [p.session, p.weekly, p.monthly].filter(
    (window): window is RateLimitWindow => window != null && !isScopedUsageWindow(p, window)
  )
}

// Time-free for the memoized clock input: a monthly that outlasts the others blocks until it resets.
function canMonthlyBlock(p: ProviderRateLimits): boolean {
  return p.monthly != null && getBlockingWindow(getStackedWindows(p), -Infinity) === p.monthly
}

function getRenderedStatusBarBuckets(
  p: ProviderRateLimits
): NonNullable<ProviderRateLimits['buckets']> {
  if (!p.buckets?.length) {
    return []
  }
  // Antigravity pool names vary by account tier; Gemini's experimental pools stay hidden.
  return p.buckets.filter(
    (bucket) =>
      p.provider === 'antigravity' ||
      STATUS_BAR_BUCKET_NAMES.has(bucket.name) ||
      isCursorUsageBucket(bucket.name) ||
      (p.provider === 'copilot' && bucket.name === COPILOT_AIC_BUCKET_NAME)
  )
}

/** Resets this chip can count down inline in verbose mode, hidden-while-blocked ones included. */
export function getStatusBarCountdownResetTimestamps(
  p: ProviderRateLimits | null,
  mode: StatusBarUsageMode,
  preference?: string
): (number | null | undefined)[] {
  if (!p || p.status === 'idle' || p.status === 'unavailable') {
    return []
  }
  const pinned = getPinnedUsageSection(p, preference)
  if (pinned) {
    return [pinned.window.resetsAt]
  }
  if (mode !== 'verbose') {
    return []
  }
  if (p.buckets?.length) {
    const buckets = getRenderedStatusBarBuckets(p)
    if (buckets.length > 0) {
      return buckets
        .filter(
          (bucket) =>
            isGroupedUsagePool(bucket) &&
            clampUsedPercent(bucket.usedPercent) >= USAGE_WARNING_PERCENT
        )
        .map((bucket) => bucket.resetsAt)
    }
    const fallback = p.session ?? p.monthly ?? p.weekly
    return fallback ? [fallback.resetsAt] : []
  }
  return [
    p.session?.resetsAt,
    p.weekly?.resetsAt,
    (!p.session && !p.weekly) || canMonthlyBlock(p) ? p.monthly?.resetsAt : null
  ]
}

/** `collapseBlocked` off gives the widest form, for measuring copies that have no clock. */
export function getStatusBarUsageSections(
  p: ProviderRateLimits | null,
  mode: StatusBarUsageMode,
  t: Translate = translate,
  now: number = Date.now(),
  collapseBlocked = true,
  preference?: string
): StatusBarUsageSection[] {
  if (!p || p.status === 'idle' || p.status === 'unavailable') {
    return []
  }
  const pinned = getPinnedUsageSection(p, preference, t, mode, now)
  if (pinned) {
    return [pinned]
  }
  if (mode === 'compact') {
    return getHeadlineSections(p, t)
  }
  if (p.buckets?.length) {
    const rendered = getRenderedStatusBarBuckets(p)
    const buckets =
      collapseBlocked && !overageCarriesTurns(p.extraUsage)
        ? dropBlockedPoolWindows(rendered, now)
        : rendered
    if (buckets.length > 0) {
      return buckets.map((bucket) => ({
        key: bucket.name,
        window: bucket,
        label: bucket.name,
        labelFirst: true
      }))
    }
    const fallback = p.session ?? p.monthly ?? p.weekly
    // Why: Copilot Free has no AIC bucket, so show its Chat/Completions headline, not an unlabeled bar.
    return fallback
      ? [{ key: 'fallback', window: fallback, label: formatSectionWindowLabel(fallback, t, now) }]
      : getHeadlineSections(p, t)
  }
  const blocking = getBlockingWindow(getStackedWindows(p), now)
  const sections = [
    p.session
      ? { key: 'session', window: p.session, label: formatSectionWindowLabel(p.session, t, now) }
      : null,
    p.weekly
      ? { key: 'weekly', window: p.weekly, label: formatSectionWindowLabel(p.weekly, t, now) }
      : null,
    p.fableWeekly
      ? {
          key: 'fableWeekly',
          window: p.fableWeekly,
          label: t('auto.components.status.bar.StatusBar.a79c64f87e', 'Fable')
        }
      : null,
    // Monthly-only providers keep their limit inline; other plans show it in the details unless it blocks them.
    p.monthly && ((!p.session && !p.weekly) || blocking === p.monthly)
      ? { key: 'monthly', window: p.monthly, label: formatSectionWindowLabel(p.monthly, t, now) }
      : null
  ].filter((section) => section !== null)
  return collapseBlocked ? dropBlockedWindows(sections, blocking) : sections
}
