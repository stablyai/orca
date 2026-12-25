const availableFrames = new WeakSet<Electron.WebFrameMain>()

export function setBotRowsShortcutAvailable(
  frame: Electron.WebFrameMain,
  available: boolean
): void {
  if (available) {
    availableFrames.add(frame)
  } else {
    availableFrames.delete(frame)
  }
}

export function canToggleBotRows(renderer: Electron.WebContents | null): boolean {
  return renderer !== null && availableFrames.has(renderer.mainFrame)
}
