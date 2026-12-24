import { SupersededClipboardWriteError } from '../../../../shared/clipboard/clipboard-text'
import { BROWSER_GUEST_COPY_CHANNEL } from '../../../../shared/browser/guest-lifecycle/browser-guest-events'

let latestCopy = 0
let webWrite = 0
let validatedWebWrite = 0
let servingWebCopy = false

export function noteClipboardWrite(): void {
  latestCopy++
  validatedWebWrite = ++webWrite
}

// Keyboard and context-menu copies can bypass the bridge entirely.
function onNativeCopy(event: ClipboardEvent): void {
  if (event.isTrusted && !servingWebCopy) {
    noteClipboardWrite()
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener?.('copy', onNativeCopy, true)
  window.addEventListener?.('cut', onNativeCopy, true)
  window.addEventListener?.(
    'ipc-message',
    (event) => {
      if (
        'channel' in event &&
        event.channel === BROWSER_GUEST_COPY_CHANNEL &&
        event.target instanceof HTMLElement &&
        event.target.tagName === 'WEBVIEW'
      ) {
        noteClipboardWrite()
      }
    },
    true
  )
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

/** Reserve the order before yielding. A rejected size check must not cancel a valid write. */
export async function beginWebClipboardWrite(validation: Promise<unknown>): Promise<() => void> {
  const write = ++webWrite
  await validation
  validatedWebWrite = Math.max(write, validatedWebWrite)
  return () => {
    if (write !== validatedWebWrite) {
      throw new SupersededClipboardWriteError('Clipboard write superseded')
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
