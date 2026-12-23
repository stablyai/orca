import type { RuntimeTerminalDriverState } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

const driverByBrowserPageId = new Map<string, RuntimeTerminalDriverState>()

// Why: a shared instance keeps getDriverForBrowserPage referentially stable for useSyncExternalStore snapshots.
export const IDLE_BROWSER_DRIVER: RuntimeTerminalDriverState = { kind: 'idle' }

type BrowserDriverChangeEvent = {
  browserPageId: string
  driver: RuntimeTerminalDriverState
}

type BrowserDriverChangeListener = (event: BrowserDriverChangeEvent) => void
const changeListeners = new Set<BrowserDriverChangeListener>()
const snapshotListeners = new Set<() => void>()
let version = 0

export function onBrowserDriverChange(listener: BrowserDriverChangeListener): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

export function subscribeBrowserDriverSnapshot(listener: () => void): () => void {
  snapshotListeners.add(listener)
  return () => {
    snapshotListeners.delete(listener)
  }
}

export function getBrowserDriverSnapshot(): number {
  return version
}

function notifyChange(event: BrowserDriverChangeEvent): void {
  version += 1
  for (const listener of changeListeners) {
    listener(event)
  }
  for (const listener of snapshotListeners) {
    listener()
  }
}

export function setDriverForBrowserPage(
  browserPageId: string,
  driver: RuntimeTerminalDriverState
): void {
  if (driver.kind !== 'mobile') {
    driverByBrowserPageId.delete(browserPageId)
  } else {
    driverByBrowserPageId.set(browserPageId, driver)
  }
  notifyChange({ browserPageId, driver })
}

export function getDriverForBrowserPage(browserPageId: string): RuntimeTerminalDriverState {
  return driverByBrowserPageId.get(browserPageId) ?? IDLE_BROWSER_DRIVER
}

export function isBrowserPageMobileDriven(browserPageId: string): boolean {
  return driverByBrowserPageId.get(browserPageId)?.kind === 'mobile'
}

export function getAllMobileDrivenBrowserPageIds(): string[] {
  return [...driverByBrowserPageId]
    .filter(([, driver]) => driver.kind === 'mobile')
    .map(([browserPageId]) => browserPageId)
}

export function hasMobileDriverForAnyBrowserPage(
  browserPageIds: readonly (string | null | undefined)[]
): boolean {
  return browserPageIds.some((pageId) => Boolean(pageId && isBrowserPageMobileDriven(pageId)))
}

export function getBrowserMobileDrivenPageIds(
  browserPageIds: readonly (string | null | undefined)[]
): Set<string> {
  const mobileDrivenPageIds = new Set<string>()
  for (const pageId of browserPageIds) {
    if (pageId && isBrowserPageMobileDriven(pageId)) {
      mobileDrivenPageIds.add(pageId)
    }
  }
  return mobileDrivenPageIds
}

export function hydrateBrowserDrivers(
  drivers: { browserPageId: string; driver: RuntimeTerminalDriverState }[]
): void {
  const affectedPageIds = new Set(driverByBrowserPageId.keys())
  driverByBrowserPageId.clear()

  for (const { browserPageId, driver } of drivers) {
    affectedPageIds.add(browserPageId)
    if (driver.kind === 'mobile') {
      driverByBrowserPageId.set(browserPageId, driver)
    }
  }

  // Notify every known page after late hydration so mounted panes cannot retain stale desktop input ownership.
  if (affectedPageIds.size === 0) {
    return
  }
  version += 1
  for (const browserPageId of affectedPageIds) {
    const event = { browserPageId, driver: getDriverForBrowserPage(browserPageId) }
    for (const listener of changeListeners) {
      listener(event)
    }
  }
  for (const listener of snapshotListeners) {
    listener()
  }
}

/** Reconcile only a subset of pages (e.g. local floating pages while viewing a remote server) without touching other pages. */
export function reconcileBrowserDriversForPages(
  ownedPageIds: ReadonlySet<string>,
  drivers: readonly { browserPageId: string; driver: RuntimeTerminalDriverState }[]
): void {
  const affectedPageIds = new Set<string>()
  for (const pageId of ownedPageIds) {
    if (driverByBrowserPageId.delete(pageId)) {
      affectedPageIds.add(pageId)
    }
  }
  for (const { browserPageId, driver } of drivers) {
    if (!ownedPageIds.has(browserPageId) || driver.kind !== 'mobile') {
      continue
    }
    driverByBrowserPageId.set(browserPageId, driver)
    affectedPageIds.add(browserPageId)
  }
  if (affectedPageIds.size === 0) {
    return
  }
  version += 1
  for (const browserPageId of affectedPageIds) {
    const event = { browserPageId, driver: getDriverForBrowserPage(browserPageId) }
    for (const listener of changeListeners) {
      listener(event)
    }
  }
  for (const listener of snapshotListeners) {
    listener()
  }
}
