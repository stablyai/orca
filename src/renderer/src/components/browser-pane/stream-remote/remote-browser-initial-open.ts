import { useCallback, useSyncExternalStore } from 'react'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../shared/browser/browser-blank-page'
import { normalizeBrowserNavigationUrl } from '../../../../../shared/browser/navigation/browser-url'
import { isBlankBrowserUrl } from '@/lib/browser/palette/browser-palette-search'
import { findPage } from '@/store/slices/browser/pages/browser-page-records'
import { useAppStore } from '@/store'

// Why 60s: placement, create and the owner-pinned goto each wait up to 15s before the open settles.
const UNSETTLED_CEILING_MS = 60_000
// Why 20s: a settled open whose host never reports must not hide the New Tab page for good.
const SETTLED_FALLBACK_MS = 20_000

type PendingOpen = { timer: ReturnType<typeof setTimeout>; sawBlank: boolean }

const pendingByPageId = new Map<string, PendingOpen>()
// A discarded staging row's open continues on the mirror row that replaced it.
const movedPageIds = new Map<string, string>()
const listeners = new Set<() => void>()
let stopObserving: (() => void) | null = null

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

function currentPageId(pageId: string): string {
  return movedPageIds.get(pageId) ?? pageId
}

function arm(pageId: string, ms: number): ReturnType<typeof setTimeout> {
  return setTimeout(() => clearRemoteBrowserPendingInitialOpen(pageId), ms)
}

/** Only an http(s) address this client asked a server page to open; blank, other schemes and unparsable input keep the New Tab page. */
export function isRemoteBrowserInitialOpenUrl(rawUrl: string | undefined): boolean {
  const url = rawUrl ? normalizeBrowserNavigationUrl(rawUrl) : null
  if (!url || url === ORCA_BROWSER_BLANK_URL) {
    return false
  }
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/** The host's blank reports precede its first commit, so only a non-blank report after a blank one, or a load error, ends the open. */
function observeHostReports(): void {
  const { browserPagesByWorkspace } = useAppStore.getState()
  for (const [pageId, pending] of pendingByPageId) {
    const page = findPage(browserPagesByWorkspace, pageId)
    if (!page) {
      continue
    }
    if (page.loadError) {
      clearRemoteBrowserPendingInitialOpen(pageId)
    } else if (isBlankBrowserUrl(page.url)) {
      pending.sawBlank = true
    } else if (pending.sawBlank) {
      clearRemoteBrowserPendingInitialOpen(pageId)
    }
  }
}

/** The page is opening the address it was created with; its blank first reports are not a New Tab. */
export function markRemoteBrowserPendingInitialOpen(pageId: string): void {
  const previous = pendingByPageId.get(pageId)
  if (previous) {
    clearTimeout(previous.timer)
  }
  pendingByPageId.set(pageId, { timer: arm(pageId, UNSETTLED_CEILING_MS), sawBlank: false })
  stopObserving ??= useAppStore.subscribe((state, prev) => {
    if (state.browserPagesByWorkspace !== prev.browserPagesByWorkspace) {
      observeHostReports()
    }
  })
  if (!previous) {
    notify()
  }
}

/** Create and its follow-up goto answered; the host now has a bounded window to report the first load. */
export function settleRemoteBrowserPendingInitialOpen(pageId: string | undefined): void {
  if (!pageId) {
    return
  }
  const id = currentPageId(pageId)
  const pending = pendingByPageId.get(id)
  if (pending) {
    clearTimeout(pending.timer)
    pending.timer = arm(id, SETTLED_FALLBACK_MS)
  }
}

export function clearRemoteBrowserPendingInitialOpen(pageId: string | undefined): void {
  if (!pageId) {
    return
  }
  const id = currentPageId(pageId)
  movedPageIds.delete(pageId)
  const pending = pendingByPageId.get(id)
  if (!pending) {
    return
  }
  clearTimeout(pending.timer)
  pendingByPageId.delete(id)
  for (const [from, to] of movedPageIds) {
    if (to === id) {
      movedPageIds.delete(from)
    }
  }
  if (pendingByPageId.size === 0) {
    stopObserving?.()
    stopObserving = null
  }
  notify()
}

/** A page created directly (not staged) whose host answered tabCreate before its first load commits. */
export function markSettledRemoteBrowserInitialOpen(pageId: string, url: string): void {
  if (isRemoteBrowserInitialOpenUrl(url)) {
    markRemoteBrowserPendingInitialOpen(pageId)
    settleRemoteBrowserPendingInitialOpen(pageId)
  }
}

/** Holds the open across a create the caller awaits: settled when it answers, cleared when it fails. */
export async function trackRemoteBrowserInitialOpen<T>(
  pageId: string,
  url: string,
  create: () => Promise<T>
): Promise<T> {
  if (!isRemoteBrowserInitialOpenUrl(url)) {
    return create()
  }
  markRemoteBrowserPendingInitialOpen(pageId)
  try {
    const created = await create()
    settleRemoteBrowserPendingInitialOpen(pageId)
    return created
  } catch (error) {
    clearRemoteBrowserPendingInitialOpen(pageId)
    throw error
  }
}

/** The staging row was discarded for a mirror row that already shows this page. */
export function transferRemoteBrowserPendingInitialOpen(
  fromPageId: string,
  toPageId: string,
  toPageBlank: boolean
): void {
  if (!pendingByPageId.has(fromPageId)) {
    return
  }
  clearRemoteBrowserPendingInitialOpen(fromPageId)
  if (toPageBlank) {
    markRemoteBrowserPendingInitialOpen(toPageId)
    // The mirror row already shows the host's blank report, so its next commit ends the open.
    pendingByPageId.get(toPageId)!.sawBlank = true
    movedPageIds.set(fromPageId, toPageId)
  }
}

/** The streamed viewport's New Tab gate: a blank page that is still opening its first address shows the stream instead. */
export function shouldShowRemoteBrowserNewTabPage(
  pageBlank: boolean,
  pendingInitialOpen: boolean
): boolean {
  return pageBlank && !pendingInitialOpen
}

export function isRemoteBrowserPendingInitialOpen(pageId: string): boolean {
  return pendingByPageId.has(pageId)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useRemoteBrowserPendingInitialOpen(pageId: string): boolean {
  const read = useCallback(() => isRemoteBrowserPendingInitialOpen(pageId), [pageId])
  return useSyncExternalStore(subscribe, read, read)
}
