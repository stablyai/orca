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
  otherOpenWindowCount: number
}): boolean {
  return (
    options.otherOpenWindowCount === 0 &&
    shouldQuitWhenAllWindowsClosed({
      platform: options.platform,
      isQuitting: false,
      isServeMode: options.isServeMode,
      hasOpenedMainWindow: options.hasOpenedMainWindow
    })
  )
}
