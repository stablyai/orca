import { useSyncExternalStore } from 'react'

// Start newly requested background pages once, ending admission at first load settlement/close; restored pages stay lazy and normal paint rules resume afterward.
// A held page creates no webview until its owner agrees, whatever shows it.
const admittedPageIds = new Set<string>()
const heldPages = new Map<string, () => boolean>()
const listeners = new Set<() => void>()

export function isBrowserPageMountAdmitted(pageId: string): boolean {
  return admittedPageIds.has(pageId)
}

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function admitBrowserPageMount(pageId: string): void {
  if (admittedPageIds.has(pageId)) {
    return
  }
  admittedPageIds.add(pageId)
  emit()
}

/** Ends admission only; a hold stays until its owner ends it. */
export function releaseBrowserPageMount(pageId: string): void {
  if (!admittedPageIds.delete(pageId)) {
    return
  }
  emit()
}

/** `attach` answers, right before the page would create its webview, whether it may. */
export function holdBrowserPageMount(pageId: string, attach: () => boolean): void {
  heldPages.set(pageId, attach)
  emit()
}

export function endBrowserPageHold(pageId: string): void {
  if (heldPages.delete(pageId)) {
    emit()
  }
}

/** Whether the page may create its webview now; a held page's owner agreeing ends the hold. */
export function claimBrowserPageAttach(pageId: string): boolean {
  const attach = heldPages.get(pageId)
  if (!attach) {
    return true
  }
  if (!attach()) {
    return false
  }
  endBrowserPageHold(pageId)
  return true
}

/** One character per page: '1' admitted, 'h' held, '0' neither. */
export function useBrowserPageMountAdmissions(pageIds: readonly string[]): string {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () =>
      pageIds
        .map((pageId) =>
          isBrowserPageMountAdmitted(pageId) ? '1' : heldPages.has(pageId) ? 'h' : '0'
        )
        .join(''),
    () => '0'.repeat(pageIds.length)
  )
}

export function useAnyBrowserPageMountAdmission(pageIds: readonly string[]): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => pageIds.some(isBrowserPageMountAdmitted),
    () => false
  )
}
