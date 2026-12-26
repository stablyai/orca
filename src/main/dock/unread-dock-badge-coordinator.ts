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

/** Past this the Dock label stays 99+, so a larger total cannot change the icon. */
const DOCK_BADGE_COUNT_CAP = 100

function normalizeCount(rawCount: number): number {
  return Number.isFinite(rawCount) ? Math.max(0, Math.trunc(rawCount)) : 0
}

/**
 * Coordinates the single aggregate Dock unread badge across all full windows.
 * Main drives while live and reporting; if main closes or reloads while secondary
 * full windows stay open, the earliest live full window takes over without flashing 0.
 * Non-snoozed Needs you items are added once, here. With no reporting window the unread
 * floor is 0 and those items still count, so closing the last window does not hide them.
 */
export class UnreadDockBadgeCoordinator {
  private readonly countByWebContentsId = new Map<number, number>()
  private needsYouCount = 0
  /** The notifications.dockUnreadBadge switch. On until settings say otherwise, matching today's badge. */
  private badgeEnabled = true
  private lastAppliedCount: number | null = null

  constructor(private readonly ports: UnreadDockBadgeCoordinatorPorts) {}

  /** Owner's non-snoozed Needs you items. Added once, not once per window. */
  setNeedsYouCount(rawCount: number): void {
    const count = normalizeCount(rawCount)
    if (count === this.needsYouCount) {
      return
    }
    this.needsYouCount = count
    this.sync(this.ports.getLiveFullWindows())
  }

  /** When the Dock badge setting is off, the icon stays clear even if items are waiting. */
  setBadgeEnabled(enabled: boolean): void {
    if (enabled === this.badgeEnabled) {
      return
    }
    this.badgeEnabled = enabled
    this.sync(this.ports.getLiveFullWindows())
  }

  reportCount(webContentsId: number, rawCount: number): void {
    const count = normalizeCount(rawCount)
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
    this.needsYouCount = 0
    this.badgeEnabled = true
    this.lastAppliedCount = null
  }

  /** Recompute from the windows that are still open. Last-window close uses this instead of forcing 0. */
  refresh(): void {
    this.sync(this.ports.getLiveFullWindows())
  }

  private sync(live: readonly UnreadDockBadgeWindowRef[]): void {
    if (!this.badgeEnabled) {
      this.apply(0)
      return
    }
    const driver = this.pickActiveDriver(live)
    const floor = driver ? (this.countByWebContentsId.get(driver.webContentsId) ?? 0) : 0
    this.apply(Math.min(DOCK_BADGE_COUNT_CAP, floor + this.needsYouCount))
  }

  private apply(nextCount: number): void {
    if (nextCount === this.lastAppliedCount) {
      return
    }
    // A fresh coordinator has nothing on the icon. Skip the empty write until a real count exists.
    if (nextCount === 0 && this.lastAppliedCount === null) {
      this.lastAppliedCount = 0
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

export function setUnreadDockBadgeNeedsYouCount(count: number): void {
  ensureWindowSyncInstalled()
  defaultCoordinator.setNeedsYouCount(count)
}

export function setUnreadDockBadgeEnabled(enabled: boolean): void {
  ensureWindowSyncInstalled()
  defaultCoordinator.setBadgeEnabled(enabled)
}

/** Last full window closed. Keeps a Needs you count and drops the unread floor. */
export function refreshUnreadDockBadge(): void {
  ensureWindowSyncInstalled()
  defaultCoordinator.refresh()
}
