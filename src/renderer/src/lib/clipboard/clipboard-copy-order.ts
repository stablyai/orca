import { SupersededClipboardWriteError } from '#shared/clipboard/clipboard-text'
import { BROWSER_GUEST_COPY_CHANNEL } from '#shared/browser/guest-lifecycle/browser-guest-events'
import { isOrcaWindowForegroundFocused } from '@/attention/orca-window-foreground-focus'

let latestCopy = 0
let webWrite = 0
let validatedWebWrite = 0
let servingWebCopy = false
let windowFocusGeneration = 0

export function noteClipboardWrite(): void {
  latestCopy++
  validatedWebWrite = ++webWrite
}

let nativeCopy: { event: Event; copy: number; write: number; validated: number } | null = null

// Keyboard and context-menu copies can bypass the bridge entirely.
function onNativeCopy(event: ClipboardEvent): void {
  if (event.isTrusted && !servingWebCopy) {
    nativeCopy = { event, copy: latestCopy, write: webWrite, validated: validatedWebWrite }
    noteClipboardWrite()
  }
}

// Why: Ctrl+C also fires copy when it only interrupts a program, and that must not cancel a pending copy.
function onNativeCopyHandled(event: ClipboardEvent): void {
  const before = nativeCopy
  nativeCopy = null
  if (
    before?.event === event &&
    latestCopy === before.copy + 1 &&
    webWrite === before.write + 1 &&
    copiedNothing(event)
  ) {
    latestCopy = before.copy
    webWrite = before.write
    validatedWebWrite = before.validated
  }
}

function copiedNothing(event: ClipboardEvent): boolean {
  const origin = event.composedPath()[0]
  // The document cannot see a selection inside a shadow root, so assume one was copied.
  if (event.defaultPrevented || !(origin instanceof Node) || origin.getRootNode() !== document) {
    return false
  }
  const field = document.activeElement
  if (
    (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) &&
    (field.selectionStart === null || field.selectionStart !== field.selectionEnd)
  ) {
    return false
  }
  return window.getSelection()?.isCollapsed ?? true
}

function onWindowBlur(): void {
  windowFocusGeneration++
}

function onVisibilityChange(): void {
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
    windowFocusGeneration++
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener?.('copy', onNativeCopy, true)
  window.addEventListener?.('cut', onNativeCopy, true)
  window.addEventListener?.('copy', onNativeCopyHandled)
  window.addEventListener?.('cut', onNativeCopyHandled)
  window.addEventListener?.('blur', onWindowBlur)
  if (typeof document !== 'undefined') {
    document.addEventListener?.('visibilitychange', onVisibilityChange)
  }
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

export function beginAsyncClipboardCopy(options?: { requireWindowFocus?: boolean }): () => boolean {
  latestCopy++
  const isCurrent = currentClipboardCopy()
  if (!options?.requireWindowFocus) {
    return isCurrent
  }
  const startedFocused = isOrcaWindowForegroundFocused()
  const startFocusGeneration = windowFocusGeneration
  return () =>
    startedFocused &&
    startFocusGeneration === windowFocusGeneration &&
    isOrcaWindowForegroundFocused() &&
    isCurrent()
}

/** Direct terminal and other bridge writes also supersede a pending copy. */
export function currentClipboardCopy(): () => boolean {
  const attempt = latestCopy
  const revision =
    (typeof window !== 'undefined' ? window.api?.ui?.clipboardWriteRevision : undefined) ??
    webClipboardWriteRevision
  const write = revision()
  return () => attempt === latestCopy && write === revision()
}
