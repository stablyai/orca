import { app } from 'electron'
import { stopDockNeedsYouBadge } from './dock-needs-you-badge-handle'
import { createDefaultLinuxLauncherBadge, type LinuxLauncherBadge } from './linux-launcher-badge'

let unreadCount = 0
let linuxLauncherBadge: LinuxLauncherBadge | null = null

function supportsDockBadge(): boolean {
  return process.platform === 'darwin' || process.platform === 'linux'
}

/** macOS Dock badge text. Empty clears it; above 99 the icon shows 99+. */
export function formatUnreadDockBadgeLabel(count: number): string {
  if (count <= 0) {
    return ''
  }
  if (count > 99) {
    return '99+'
  }
  return String(count)
}

function applyDockBadge(): void {
  if (process.platform === 'darwin') {
    app.dock?.setBadge(formatUnreadDockBadgeLabel(unreadCount))
    return
  }
  if (process.platform === 'linux') {
    linuxLauncherBadge ??= createDefaultLinuxLauncherBadge()
    linuxLauncherBadge.setCount(unreadCount)
  }
}

export function setUnreadDockBadgeCount(count: number): void {
  if (!supportsDockBadge()) {
    return
  }

  unreadCount = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0

  applyDockBadge()
}

/** Quit path: lets the Linux helper hide the badge and exit instead of being orphaned. */
export function disposeUnreadDockBadge(): void {
  // Stop the reader first so a late snooze wake cannot restore the badge.
  stopDockNeedsYouBadge()
  setUnreadDockBadgeCount(0)
  linuxLauncherBadge?.dispose()
  linuxLauncherBadge = null
}
