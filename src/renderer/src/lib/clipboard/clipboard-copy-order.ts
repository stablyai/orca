let latestCopy = 0
let webWrite = 0
let servingWebCopy = false

// Keyboard and context-menu copies can bypass the bridge entirely.
function onNativeCopy(event: ClipboardEvent): void {
  if (event.isTrusted && !servingWebCopy) {
    latestCopy++
    webWrite++
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener?.('copy', onNativeCopy, true)
  window.addEventListener?.('cut', onNativeCopy, true)
}

export function runWebCopyFallback(copy: () => boolean): boolean {
  servingWebCopy = true
  try {
    return copy()
  } finally {
    servingWebCopy = false
  }
}

export function webClipboardWriteRevision(): number {
  return webWrite
}

/** A pending lookup can still fail. Only another write cancels a browser write in progress. */
export function beginWebClipboardWrite(): () => void {
  const write = ++webWrite
  return () => {
    if (write !== webWrite) {
      throw new DOMException('Clipboard write superseded', 'AbortError')
    }
  }
}

export function beginAsyncClipboardCopy(): () => boolean {
  latestCopy++
  return currentClipboardCopy()
}

/** Direct terminal and other bridge writes also supersede a pending copy. */
export function currentClipboardCopy(): () => boolean {
  const attempt = latestCopy
  const revision = window.api.ui.clipboardWriteRevision ?? webClipboardWriteRevision
  const write = revision()
  return () => attempt === latestCopy && write === revision()
}
