import { isCurrentPlatformIosWeb } from '@/app-shell/platform/ios-web-platform'

export type TerminalImeInputContextRefocusScheduler = typeof scheduleNextFrame

export type TerminalImeInputContextRefreshOptions = {
  /** Override the macOS check (tests). Defaults to the navigator user agent. */
  isMac?: boolean
  /** Called with the settled owner when the scheduled refocus does not land. */
  onRefocusSkipped?: (activeElement: Element | null) => void
  /** Override the refocus scheduler (tests). Defaults to requestAnimationFrame. */
  scheduleRefocus?: TerminalImeInputContextRefocusScheduler
}

type PendingImeRefocus = {
  cancel?: () => void
  skipHandlers: ((active: Element | null) => void)[]
}

const refreshingHelpers = new WeakSet<HTMLElement>()
// Why: overlapping refreshes drop the first typed character (#9233), so requests in one frame share a refocus.
const pendingRefocusByHelper = new WeakMap<HTMLElement, PendingImeRefocus>()
const pendingRefocusHelpers = new Set<HTMLElement>()

/** A field the OS input method composes into, whose input context can outlive its focus. */
export function isTextEntryElement(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) {
    return true
  }
  if (target instanceof HTMLInputElement) {
    return TEXT_INPUT_TYPES.has(target.type)
  }
  return target instanceof HTMLElement && target.isContentEditable
}

// Why an allowlist: date, color, range and the like never compose, and a needless refresh risks #9233.
// `type` reads back as 'text' when the attribute is missing or unknown.
const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'password', 'tel', 'url'])

export function isTerminalImeInputContextRefreshing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && refreshingHelpers.has(target)
}

/** Fast O(1) check so callers skip container walks when no IME refocus is in flight. */
export function hasPendingTerminalImeInputContextRefocus(): boolean {
  return pendingRefocusHelpers.size > 0
}

/** The helper is blurred only until its scheduled refocus, so callers can treat it as focused. */
export function isTerminalImeInputContextRefocusPending(helper: HTMLElement): boolean {
  return pendingRefocusByHelper.has(helper)
}

function cancelPendingTerminalImeInputContextRefocus(helper: HTMLElement): boolean {
  const pending = pendingRefocusByHelper.get(helper)
  if (!pending) {
    return false
  }
  pending.cancel?.()
  pendingRefocusByHelper.delete(helper)
  pendingRefocusHelpers.delete(helper)
  const active = helper.ownerDocument.activeElement
  for (const handler of pending.skipHandlers) {
    handler(active)
  }
  return true
}

/** Cancel any pending IME refocus for helpers owned by `container`, returning the most recent cancelled helper. */
export function cancelPendingTerminalImeInputContextRefocusIn(
  container: HTMLElement
): HTMLElement | null {
  if (pendingRefocusHelpers.size === 0) {
    return null
  }
  let cancelledHelper: HTMLElement | null = null
  for (const helper of Array.from(pendingRefocusHelpers)) {
    if (container.contains(helper) && cancelPendingTerminalImeInputContextRefocus(helper)) {
      cancelledHelper = helper
    }
  }
  return cancelledHelper
}

/** Cancel every pending IME refocus in the window (for example, when a titlebar drag starts). */
export function cancelAllPendingTerminalImeInputContextRefocus(): void {
  if (pendingRefocusHelpers.size === 0) {
    return
  }
  for (const helper of Array.from(pendingRefocusHelpers)) {
    cancelPendingTerminalImeInputContextRefocus(helper)
  }
}

// Why not iOS web: its UA also says Mac, and a blur there drops the on-screen keyboard for good.
function isMacUserAgent(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    navigator.userAgent.includes('Mac') &&
    !isCurrentPlatformIosWeb()
  )
}

export function scheduleNextFrame(callback: () => void): () => void {
  if (typeof requestAnimationFrame === 'function') {
    const id = requestAnimationFrame(callback)
    return () => cancelAnimationFrame(id)
  }
  const timer = setTimeout(callback, 0)
  return () => clearTimeout(timer)
}

export function isDocumentBodyOrNull(
  activeElement: Element | null,
  ownerDocument: Document
): boolean {
  return activeElement === null || activeElement === ownerDocument.body
}

export function refreshTerminalImeInputContext(
  helper: HTMLElement,
  options: TerminalImeInputContextRefreshOptions
): boolean {
  const isMac = options.isMac ?? isMacUserAgent()
  if (!isMac || !helper.isConnected) {
    return false
  }

  const pendingExisting = pendingRefocusByHelper.get(helper)
  if (pendingExisting) {
    if (options.onRefocusSkipped) {
      pendingExisting.skipHandlers.push(options.onRefocusSkipped)
    }
    return true
  }
  // Supersede any other helper's in-flight IME refocus so an older frame cannot steal focus back.
  if (pendingRefocusHelpers.size > 0) {
    for (const other of Array.from(pendingRefocusHelpers)) {
      if (other !== helper) {
        cancelPendingTerminalImeInputContextRefocus(other)
      }
    }
  }
  const ownerDocument = helper.ownerDocument
  // Blur/refocus rebuilds stale macOS NSTextInputContext after xterm focus handoffs so CJK input resumes.
  refreshingHelpers.add(helper)
  try {
    helper.blur()
  } finally {
    refreshingHelpers.delete(helper)
  }

  const schedule = options.scheduleRefocus ?? scheduleNextFrame
  const pending: PendingImeRefocus = {
    skipHandlers: options.onRefocusSkipped ? [options.onRefocusSkipped] : []
  }
  pendingRefocusByHelper.set(helper, pending)
  pendingRefocusHelpers.add(helper)
  const refocusSkipped = (active: Element | null): void => {
    for (const handler of pending.skipHandlers) {
      handler(active)
    }
  }
  pending.cancel = schedule(() => {
    if (pendingRefocusByHelper.get(helper) !== pending) {
      return
    }
    pendingRefocusByHelper.delete(helper)
    pendingRefocusHelpers.delete(helper)
    if (!helper.isConnected) {
      refocusSkipped(ownerDocument.activeElement)
      return
    }
    const active = ownerDocument.activeElement
    if (active === helper || isDocumentBodyOrNull(active, ownerDocument)) {
      helper.focus()
      if (ownerDocument.activeElement !== helper) {
        refocusSkipped(ownerDocument.activeElement)
      }
      return
    }
    refocusSkipped(active)
  })

  return true
}
