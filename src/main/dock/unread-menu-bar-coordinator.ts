import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import { parseMenuBarActivitySnapshot } from '../../shared/tray/menu-bar-activity-codec'
import {
  EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT,
  sameMenuBarActivitySnapshot,
  type MenuBarActivitySnapshot
} from '../../shared/tray/menu-bar-activity-types'
import { setTrayActivitySnapshot, setTrayUnreadCount } from '../tray/system-tray'
import {
  fullAppWindows,
  isAppWindowRendererCrashed,
  onAppWindowsChanged
} from '../window/app-window-registry'
import {
  UnreadDockBadgeCoordinator,
  type UnreadDockBadgeWindowRef
} from './unread-dock-badge-coordinator'

export type MenuBarActivityCoordinatorPorts = {
  readonly getLiveFullWindows: () => readonly UnreadDockBadgeWindowRef[]
  readonly applySnapshot: (snapshot: MenuBarActivitySnapshot) => void
  /** Optional authoritative main-process preference gate; defaults to enabled when omitted. */
  readonly isEnabled?: () => boolean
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
    if (this.ports.isEnabled && !this.ports.isEnabled()) {
      this.snapshotByWebContentsId.delete(webContentsId)
      this.sync(live)
      return
    }
    this.snapshotByWebContentsId.set(webContentsId, snapshot)
    this.sync(live)
  }

  /** Re-evaluate displayed state after the main-process activity-display preference changes. */
  syncPreference(): void {
    if (this.ports.isEnabled && !this.ports.isEnabled()) {
      this.snapshotByWebContentsId.clear()
    }
    this.sync(this.ports.getLiveFullWindows())
  }

  dropWindow(webContentsId: number): void {
    const hadEntry = this.snapshotByWebContentsId.delete(webContentsId)
    const live = this.ports.getLiveFullWindows()
    if (hadEntry || live.length === 0) {
      this.sync(live)
    }
  }

  /**
   * Withhold a reloading window's cached snapshot so another live window can drive (or empty when none exists).
   * Returns a cancel callback that restores the snapshot if the navigation aborts and the original document survives.
   */
  suspendWindowForReload(webContentsId: number): () => void {
    const hadEntry = this.snapshotByWebContentsId.has(webContentsId)
    const saved = this.snapshotByWebContentsId.get(webContentsId)
    if (hadEntry) {
      this.snapshotByWebContentsId.delete(webContentsId)
      this.sync(this.ports.getLiveFullWindows())
    }
    let settled = false
    return () => {
      if (settled || !hadEntry || !saved) {
        return
      }
      settled = true
      if (this.snapshotByWebContentsId.has(webContentsId)) {
        return
      }
      const live = this.ports.getLiveFullWindows()
      if (!live.some((entry) => entry.webContentsId === webContentsId)) {
        return
      }
      this.snapshotByWebContentsId.set(webContentsId, saved)
      this.sync(live)
    }
  }

  reset(): void {
    this.snapshotByWebContentsId.clear()
    this.lastApplied = null
  }

  private sync(live: readonly UnreadDockBadgeWindowRef[]): void {
    const enabled = this.ports.isEnabled ? this.ports.isEnabled() : true
    const driver = enabled ? this.pickActiveDriver(live) : null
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

let activityPreferenceReader: (() => boolean) | null = null

export function setMenuBarActivityPreferenceReader(reader: (() => boolean) | null): void {
  activityPreferenceReader = reader
  defaultMenuBarActivityCoordinator.syncPreference()
}

export function syncMenuBarActivityPreference(): void {
  defaultMenuBarActivityCoordinator.syncPreference()
}

const liveNonCrashedFullWindows = () =>
  fullAppWindows().filter((entry) => !isAppWindowRendererCrashed(entry))

const defaultMenuBarCoordinator = new UnreadDockBadgeCoordinator({
  getLiveFullWindows: liveNonCrashedFullWindows,
  applyCount: setTrayUnreadCount
})

const defaultMenuBarActivityCoordinator = new MenuBarActivityCoordinator({
  getLiveFullWindows: liveNonCrashedFullWindows,
  applySnapshot: setTrayActivitySnapshot,
  isEnabled: () => (activityPreferenceReader ? activityPreferenceReader() : true)
})

let windowSyncInstalled = false
const rendererGoneCleanups = new Map<number, () => void>()

function attachRendererGoneDrop(entry: ReturnType<typeof fullAppWindows>[number]): void {
  if (entry.trust !== 'full' || rendererGoneCleanups.has(entry.webContentsId)) {
    return
  }
  const contents = entry.window.webContents
  if (typeof contents.on !== 'function') {
    return
  }
  const onGone = (): void => {
    defaultMenuBarCoordinator.dropWindow(entry.webContentsId)
    defaultMenuBarActivityCoordinator.dropWindow(entry.webContentsId)
  }
  contents.on('render-process-gone', onGone)
  rendererGoneCleanups.set(entry.webContentsId, () => {
    if (typeof contents.off === 'function') {
      contents.off('render-process-gone', onGone)
    }
  })
}

function detachRendererGoneDrop(webContentsId: number): void {
  rendererGoneCleanups.get(webContentsId)?.()
  rendererGoneCleanups.delete(webContentsId)
}

function ensureWindowSyncInstalled(): void {
  if (windowSyncInstalled) {
    return
  }
  windowSyncInstalled = true
  for (const entry of fullAppWindows()) {
    attachRendererGoneDrop(entry)
  }
  onAppWindowsChanged((event) => {
    if (event.entry.trust !== 'full') {
      return
    }
    if (event.type === 'registered') {
      attachRendererGoneDrop(event.entry)
    } else if (event.type === 'unregistered') {
      detachRendererGoneDrop(event.entry.webContentsId)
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

export function suspendUnreadMenuBarWindowForReload(webContentsId: number): () => void {
  ensureWindowSyncInstalled()
  return defaultMenuBarActivityCoordinator.suspendWindowForReload(webContentsId)
}
