import { BrowserWindow, screen, type WebContents } from 'electron'

export function readScreencastHostDeviceScaleFactor(guest: WebContents): number {
  // Server windows use offscreen:true, whose compositor defaults to 1 regardless of the display.
  if (guest.isOffscreen()) {
    return 1
  }
  const bounds = BrowserWindow.fromWebContents(guest.hostWebContents ?? guest)?.getBounds()
  return (bounds ? screen.getDisplayMatching(bounds) : screen.getPrimaryDisplay()).scaleFactor
}
