// Registered by the desktop main process; orcad has no window to open and leaves it unset.
let openWindowInBackground: (() => void) | null = null
let openMobilePairingUi: ((environmentId?: string) => boolean) | null = null

export function setBackgroundWindowOpener(opener: () => void): void {
  openWindowInBackground = opener
}

export function setMobilePairingUiOpener(opener: (environmentId?: string) => boolean): void {
  openMobilePairingUi = opener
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
