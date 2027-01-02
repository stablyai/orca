import { app } from 'electron'
import { createDefaultLinuxLauncherBadge, type LinuxLauncherBadge } from './linux-launcher-badge'
import { setTaskbarBadge } from './windows-taskbar-badge'

let unreadCount = 0
let linuxLauncherBadge: LinuxLauncherBadge | null = null
let stopWatchingTaskbar: (() => void) | null = null

function supportsDockBadge(): boolean {
  return (
    process.platform === 'darwin' || process.platform === 'linux' || process.platform === 'win32'
  )
}

function applyDockBadge(): void {
  if (process.platform === 'linux') {
    linuxLauncherBadge ??= createDefaultLinuxLauncherBadge()
    linuxLauncherBadge.setCount(unreadCount)
    return
  }
  const label = unreadCount === 0 ? '' : unreadCount > 99 ? '99+' : String(unreadCount)
  if (process.platform === 'darwin') {
    app.dock?.setBadge(label)
  }
  if (process.platform === 'win32') {
    stopWatchingTaskbar?.()
    stopWatchingTaskbar = setTaskbarBadge(label)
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
  stopWatchingTaskbar?.()
  stopWatchingTaskbar = null
  linuxLauncherBadge?.dispose()
  linuxLauncherBadge = null
}
