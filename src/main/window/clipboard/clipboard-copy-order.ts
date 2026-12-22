// Native menu commands bypass the async publisher. Keep their ordering available without loading it.
export function createClipboardCopyOrder() {
  let sequence = 0
  let fence = 0
  let clearing: Promise<void> | undefined
  function reserve() {
    return ++sequence
  }
  function published(request = reserve()) {
    // An earlier async write can finish after a native Copy command.
    fence = Math.max(fence, request)
  }
  async function runCleanup(write: () => Promise<void>) {
    clearing = write()
    try {
      await clearing
    } finally {
      clearing = undefined
    }
  }
  async function copyNative(
    target: Pick<Electron.WebContents, 'copy' | 'isDestroyed' | 'isFocused'> & {
      readonly focusedFrame: Pick<Electron.WebFrameMain, 'detached'> | null
    }
  ) {
    try {
      if (clearing) {
        const frame = target.focusedFrame
        // A failed clear must also release Copy. Never redirect it to a different page.
        await clearing.catch(() => {})
        if (
          !frame ||
          frame.detached ||
          target.isDestroyed() ||
          !target.isFocused() ||
          target.focusedFrame !== frame
        ) {
          return false
        }
      }
      target.copy()
      published()
      return true
    } catch {
      return false
    }
  }
  return {
    runCleanup,
    copyNative,
    reserve,
    published,
    snapshot: () => fence,
    superseded: (request: number) => fence > request
  }
}

export const clipboardCopyOrder = createClipboardCopyOrder()
