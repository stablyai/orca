import type { Tray } from 'electron'
import { translateMain } from '../i18n/main-i18n'
import { MacMenuBarTray } from './mac-menu-bar-tray'

export type MenuBarTitleCounts = {
  readonly working: number
  readonly unread: number
}

export function normalizeMenuBarUnreadCount(count: number): number {
  return Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0
}

function formatCappedCount(count: number): string {
  return count > 99 ? '99+' : String(count)
}

/**
 * Format the macOS status item title next to the tray icon as `<working>·<unread>`:
 * - Left = in-progress (working), right = unread completed/attention.
 * - Both 0 -> empty string (icon only, never `0·0`).
 * - Either > 0 -> keep both positions (e.g. `1·2`, `1·0`, `0·2`, `99+·2`).
 */
export function formatMenuBarActivityTitle(counts: MenuBarTitleCounts): string {
  const working = normalizeMenuBarUnreadCount(counts.working)
  const unread = normalizeMenuBarUnreadCount(counts.unread)
  if (working === 0 && unread === 0) {
    return ''
  }
  return `${formatCappedCount(working)}·${formatCappedCount(unread)}`
}

/**
 * Format a descriptive tooltip suffix when menu bar counts are active, e.g.
 * `1 in progress · 2 unread` / `1 进行中 · 2 未读`, or null when both counts are 0.
 */
export function formatMenuBarActivityTooltipSummary(counts: MenuBarTitleCounts): string | null {
  const working = normalizeMenuBarUnreadCount(counts.working)
  const unread = normalizeMenuBarUnreadCount(counts.unread)
  if (working === 0 && unread === 0) {
    return null
  }
  return translateMain('tray.menuBarCountsTooltip', '{{working}} in progress · {{unread}} unread', {
    working: formatCappedCount(working),
    unread: formatCappedCount(unread)
  })
}

/**
 * Format the macOS tray tooltip: prefers active counts summary (`1 in progress · 2 unread`),
 * else the waiting-activity tooltip when attention is active, else the base tooltip.
 */
export function formatMacMenuBarTooltip(
  base: string,
  isDev: boolean,
  attention: boolean,
  counts: MenuBarTitleCounts
): string {
  const countsSummary = formatMenuBarActivityTooltipSummary(counts)
  if (countsSummary) {
    return `${base} - ${countsSummary}`
  }
  if (attention) {
    return isDev
      ? `${base} - ${translateMain('tray.activityWaitingSuffix', 'activity waiting')}`
      : translateMain('tray.activityWaiting', 'Orca - activity waiting')
  }
  return base
}

export function formatMenuBarUnreadTitle(count: number): string {
  return formatMenuBarActivityTitle({ working: 0, unread: count })
}

export function applyMacMenuBarActivityTitle(
  tray: Tray | MacMenuBarTray,
  counts: MenuBarTitleCounts
): void {
  if (process.platform !== 'darwin' || tray.isDestroyed()) {
    return
  }
  const title = formatMenuBarActivityTitle(counts)
  if (tray instanceof MacMenuBarTray) {
    tray.setTitle(title)
  } else {
    tray.setTitle(title, { fontType: 'monospacedDigit' })
  }
}

export function applyMacMenuBarUnreadTitle(tray: Tray | MacMenuBarTray, count: number): void {
  applyMacMenuBarActivityTitle(tray, { working: 0, unread: count })
}
