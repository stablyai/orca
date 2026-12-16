const focusedChildFrames = new WeakMap<Electron.WebContents, Set<string>>()

/** Child frames do not report their edits; a draft needs focus in its frame first. */
export function mayHaveChildFrameDraft(guest: Electron.WebContents): boolean {
  try {
    noteFocusedChildFrame(guest)
    // Electron can omit or throw for the frame list of a disposed render frame.
    const frames: unknown = guest.mainFrame.framesInSubtree
    const focused = focusedChildFrames.get(guest)
    return !Array.isArray(frames) || frames.some((frame) => focused?.has(frameKey(frame)))
  } catch {
    return true
  }
}

/** Input is when focus can move, and a guest reports no focused frame once the app UI takes it. */
export function trackChildFrameFocus(guest: Electron.WebContents, changed: () => void): () => void {
  const inputReceived = (): void => {
    try {
      if (noteFocusedChildFrame(guest)) {
        changed()
      }
    } catch {
      // A disposed frame has no draft left to keep.
    }
  }
  guest.on('before-input-event', inputReceived)
  guest.on('before-mouse-event', inputReceived)
  return () => {
    guest.off('before-input-event', inputReceived)
    guest.off('before-mouse-event', inputReceived)
  }
}

function noteFocusedChildFrame(guest: Electron.WebContents): boolean {
  const frame = guest.focusedFrame
  if (!frame?.parent) {
    return false
  }
  const focused = focusedChildFrames.get(guest) ?? new Set<string>()
  focusedChildFrames.set(guest, focused)
  const key = frameKey(frame)
  const added = !focused.has(key)
  focused.add(key)
  return added
}

function frameKey(frame: Electron.WebFrameMain): string {
  return `${frame.processId}:${frame.frameToken}`
}
