import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import { fullAppWindows, onAppWindowsChanged } from '../window/app-window-registry'
import { setUnreadDockBadgeCount } from './unread-badge'

export type UnreadDockBadgeWindowRef = {
  readonly windowKey: string
  readonly webContentsId: number
}

export type UnreadDockBadgeCoordinatorPorts = {
  readonly getLiveFullWindows: () => readonly UnreadDockBadgeWindowRef[]
  readonly applyCount: (count: number) => void
}

/**
 * Coordinates the single aggregate Dock unread badge across all full windows.
 * Main drives while live and reporting; if main closes or reloads while secondary
 * full windows stay open, the earliest live full window takes over without flashing 0.
 */
export class UnreadDockBadgeCoordinator {
  private readonly countByWebContentsId = new Map<number, number>()
  private lastAppliedCount: number | null = null

  constructor(private readonly ports: UnreadDockBadgeCoordinatorPorts) {}

  reportCount(webContentsId: number, rawCount: number): void {
    const count = Number.isFinite(rawCount) ? Math.max(0, Math.trunc(rawCount)) : 0
    const live = this.ports.getLiveFullWindows()
    if (!live.some((entry) => entry.webContentsId === webContentsId)) {
      return
    }
    this.countByWebContentsId.set(webContentsId, count)
    this.sync(live)
  }

  dropWindow(webContentsId: number): void {
    const hadEntry = this.countByWebContentsId.delete(webContentsId)
    const live = this.ports.getLiveFullWindows()
    if (hadEntry || live.length === 0) {
      this.sync(live)
    }
  }

  reset(): void {
    this.countByWebContentsId.clear()
    this.lastAppliedCount = null
  }

  private sync(live: readonly UnreadDockBadgeWindowRef[]): void {
    const driver = this.pickActiveDriver(live)
    const nextCount = driver ? (this.countByWebContentsId.get(driver.webContentsId) ?? 0) : 0
    if (nextCount === this.lastAppliedCount) {
      return
    }
    this.lastAppliedCount = nextCount
    this.ports.applyCount(nextCount)
  }

  private pickActiveDriver(
    live: readonly UnreadDockBadgeWindowRef[]
  ): UnreadDockBadgeWindowRef | null {
    let fallback: UnreadDockBadgeWindowRef | null = null
    for (const entry of live) {
      if (!this.countByWebContentsId.has(entry.webContentsId)) {
        continue
      }
      if (entry.windowKey === MAIN_WINDOW_KEY) {
        return entry
      }
      if (fallback === null) {
        fallback = entry
      }
    }
    return fallback
  }
}

const defaultCoordinator = new UnreadDockBadgeCoordinator({
  getLiveFullWindows: () => fullAppWindows(),
  applyCount: setUnreadDockBadgeCount
})

let windowSyncInstalled = false

function ensureWindowSyncInstalled(): void {
  if (windowSyncInstalled) {
    return
  }
  windowSyncInstalled = true
  onAppWindowsChanged((event) => {
    if (event.type === 'unregistered' && event.entry.trust === 'full') {
      defaultCoordinator.dropWindow(event.entry.webContentsId)
    }
  })
}

export function reportUnreadDockBadgeCount(webContentsId: number, count: number): void {
  ensureWindowSyncInstalled()
  defaultCoordinator.reportCount(webContentsId, count)
}

export function dropUnreadDockBadgeWindow(webContentsId: number): void {
  ensureWindowSyncInstalled()
  defaultCoordinator.dropWindow(webContentsId)
}
