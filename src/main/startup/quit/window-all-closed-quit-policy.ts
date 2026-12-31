import { BrowserWindow } from 'electron'

function countOtherOpenBrowserWindows(window: BrowserWindow): number | null {
  if (typeof BrowserWindow?.getAllWindows !== 'function') {
    return null
  }
  let count = 0
  for (const candidate of BrowserWindow.getAllWindows()) {
    if (candidate !== window && !candidate.isDestroyed()) {
      count += 1
    }
  }
  return count
}

export function shouldQuitWhenAllWindowsClosed(options: {
  platform: NodeJS.Platform
  isQuitting: boolean
  isServeMode: boolean
  hasOpenedMainWindow: boolean
}): boolean {
  if (options.isQuitting) {
    return true
  }
  // Hidden helper windows (extension native pages) can close before the first main window exists.
  if (options.isServeMode || !options.hasOpenedMainWindow) {
    return false
  }
  return options.platform !== 'darwin'
}

export function closingWindowQuitsApp(options: {
  platform: NodeJS.Platform
  isServeMode: boolean
  hasOpenedMainWindow: boolean
  closingWindow: BrowserWindow
}): boolean {
  return (
    shouldQuitWhenAllWindowsClosed({
      platform: options.platform,
      isQuitting: false,
      isServeMode: options.isServeMode,
      hasOpenedMainWindow: options.hasOpenedMainWindow
    }) && countOtherOpenBrowserWindows(options.closingWindow) === 0
  )
}
