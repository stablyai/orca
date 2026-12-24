import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import { parseMenuBarActivitySnapshot } from '../../shared/tray/menu-bar-activity-codec'
import {
  EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT,
  sameMenuBarActivitySnapshot,
  type MenuBarActivitySnapshot
} from '../../shared/tray/menu-bar-activity-types'
import { setTrayActivitySnapshot, setTrayUnreadCount } from '../tray/system-tray'
import { fullAppWindows, onAppWindowsChanged } from '../window/app-window-registry'
import {
  UnreadDockBadgeCoordinator,
  type UnreadDockBadgeWindowRef
} from './unread-dock-badge-coordinator'

export type MenuBarActivityCoordinatorPorts = {
  readonly getLiveFullWindows: () => readonly UnreadDockBadgeWindowRef[]
  readonly applySnapshot: (snapshot: MenuBarActivitySnapshot) => void
}

/**
 * Coordinates the single macOS menu bar Unread/Working dropdown across all full windows.
 * Main drives while live and reporting; if main closes or reloads while secondary full
 * windows stay open, the earliest live full window takes over without flashing empty.
 */
export class MenuBarActivityCoordinator {
  private readonly snapshotByWebContentsId = new Map<number, MenuBarActivitySnapshot>()
  private lastApplied: MenuBarActivitySnapshot | null = null

  constructor(private readonly ports: MenuBarActivityCoordinatorPorts) {}

  reportSnapshot(webContentsId: number, raw: unknown): void {
    const snapshot = parseMenuBarActivitySnapshot(raw)
    const live = this.ports.getLiveFullWindows()
    if (!live.some((entry) => entry.webContentsId === webContentsId)) {
      return
    }
    this.snapshotByWebContentsId.set(webContentsId, snapshot)
    this.sync(live)
  }

  dropWindow(webContentsId: number): void {
    const hadEntry = this.snapshotByWebContentsId.delete(webContentsId)
    const live = this.ports.getLiveFullWindows()
    if (hadEntry || live.length === 0) {
      this.sync(live)
    }
  }

  reset(): void {
    this.snapshotByWebContentsId.clear()
    this.lastApplied = null
  }

  private sync(live: readonly UnreadDockBadgeWindowRef[]): void {
    const driver = this.pickActiveDriver(live)
    const next = driver
      ? (this.snapshotByWebContentsId.get(driver.webContentsId) ?? EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT)
      : EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT
    if (sameMenuBarActivitySnapshot(next, this.lastApplied)) {
      return
    }
    this.lastApplied = next
    this.ports.applySnapshot(next)
  }

  private pickActiveDriver(
    live: readonly UnreadDockBadgeWindowRef[]
  ): UnreadDockBadgeWindowRef | null {
    let fallback: UnreadDockBadgeWindowRef | null = null
    for (const entry of live) {
      if (!this.snapshotByWebContentsId.has(entry.webContentsId)) {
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

const defaultMenuBarCoordinator = new UnreadDockBadgeCoordinator({
  getLiveFullWindows: () => fullAppWindows(),
  applyCount: setTrayUnreadCount
})

const defaultMenuBarActivityCoordinator = new MenuBarActivityCoordinator({
  getLiveFullWindows: () => fullAppWindows(),
  applySnapshot: setTrayActivitySnapshot
})

let windowSyncInstalled = false

function ensureWindowSyncInstalled(): void {
  if (windowSyncInstalled) {
    return
  }
  windowSyncInstalled = true
  onAppWindowsChanged((event) => {
    if (event.type === 'unregistered' && event.entry.trust === 'full') {
      defaultMenuBarCoordinator.dropWindow(event.entry.webContentsId)
      defaultMenuBarActivityCoordinator.dropWindow(event.entry.webContentsId)
    }
  })
}

export function reportUnreadMenuBarCount(webContentsId: number, count: number): void {
  ensureWindowSyncInstalled()
  defaultMenuBarCoordinator.reportCount(webContentsId, count)
}

export function reportMenuBarActivitySnapshot(webContentsId: number, snapshot: unknown): void {
  ensureWindowSyncInstalled()
  defaultMenuBarActivityCoordinator.reportSnapshot(webContentsId, snapshot)
}

export function dropUnreadMenuBarWindow(webContentsId: number): void {
  ensureWindowSyncInstalled()
  defaultMenuBarCoordinator.dropWindow(webContentsId)
  defaultMenuBarActivityCoordinator.dropWindow(webContentsId)
}
