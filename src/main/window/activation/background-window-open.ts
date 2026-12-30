// Registered by the desktop main process; orcad has no window to open and leaves it unset.
let openWindowInBackground: (() => void) | null = null
let openMobilePairingUi: ((environmentId?: string) => boolean) | null = null
let pendingOpenMobilePairing: { webContentsId: number; environmentId?: string } | null = null

export function setBackgroundWindowOpener(opener: () => void): void {
  openWindowInBackground = opener
}

export function setMobilePairingUiOpener(opener: (environmentId?: string) => boolean): void {
  openMobilePairingUi = opener
}

export function dispatchMobilePairingUiOpen(
  win: {
    isDestroyed(): boolean
    webContents: {
      id: number
      isDestroyed(): boolean
      isLoadingMainFrame(): boolean
      send(channel: string, payload: { environmentId?: string }): void
    }
  } | null,
  environmentId: string | undefined,
  focusWindow: () => void
): boolean {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
    return false
  }
  pendingOpenMobilePairing = { webContentsId: win.webContents.id, environmentId }
  if (!process.env.ORCA_BACKGROUND_LAUNCH) {
    focusWindow()
  }
  if (!win.webContents.isLoadingMainFrame()) {
    win.webContents.send('ui:openMobilePairing', { environmentId })
  }
  return true
}

export function consumePendingOpenMobilePairing(
  webContentsId: number
): { environmentId?: string } | null {
  if (pendingOpenMobilePairing?.webContentsId !== webContentsId) {
    return null
  }
  const pending = pendingOpenMobilePairing
  pendingOpenMobilePairing = null
  return { environmentId: pending.environmentId }
}

/** Shows Orca's window without taking the foreground; false when this host has no desktop. */
export function requestBackgroundWindowOpen(): boolean {
  if (!openWindowInBackground) {
    return false
  }
  openWindowInBackground()
  return true
}

/** Opens Settings > Mobile in the desktop window (never returns credentials); false without a desktop. */
export function requestMobilePairingUiOpen(environmentId?: string): boolean {
  return openMobilePairingUi ? openMobilePairingUi(environmentId) : false
}
