import { useCallback, useSyncExternalStore } from 'react'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../shared/browser/browser-blank-page'
import { normalizeBrowserNavigationUrl } from '../../../../../shared/browser/navigation/browser-url'
import { isBlankBrowserUrl } from '@/lib/browser/palette/browser-palette-search'
import { findPage } from '@/store/slices/browser/pages/browser-page-records'
import { useAppStore } from '@/store'

// Why 60s: placement, create and the owner-pinned goto each wait up to 15s before the open settles.
const UNSETTLED_CEILING_MS = 60_000
// Why 20s: a settled open whose host never reports must not hide the New Tab page for good.
const SETTLED_FALLBACK_MS = 20_000

type PendingOpen = {
  timer: ReturnType<typeof setTimeout>
  deadlineAt: number
  settled: boolean
  /** The row this client wrote with the requested address; null when every non-staged report is the host's. */
  localRow: BrowserPage | null
}

const pendingByPageId = new Map<string, PendingOpen>()
// A replaced staging row's open continues on the row that replaced it.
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

function arm(pageId: string, deadlineAt: number): ReturnType<typeof setTimeout> {
  return setTimeout(
    () => clearRemoteBrowserPendingInitialOpen(pageId),
    Math.max(0, deadlineAt - Date.now())
  )
}

/** Only an http(s) address this client asked a server page to open; blank, other schemes and anything that fails to normalize or parse keep the New Tab page. */
export function isRemoteBrowserInitialOpenUrl(rawUrl: string | undefined): boolean {
  try {
    const url = rawUrl ? normalizeBrowserNavigationUrl(rawUrl) : null
    if (!url || url === ORCA_BROWSER_BLANK_URL) {
      return false
    }
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/** Ends an open on the host's first commit or failure, or when its page is gone; staged rows and our own requested address do not count. */
function observeHostReports(): void {
  const { browserPagesByWorkspace, remoteBrowserPageHandlesByPageId } = useAppStore.getState()
  for (const [pageId, pending] of pendingByPageId) {
    const page = findPage(browserPagesByWorkspace, pageId)
    if (
      !page ||
      page.loadError ||
      (remoteBrowserPageHandlesByPageId[pageId]?.staged !== true &&
        !isBlankBrowserUrl(page.url) &&
        page !== pending.localRow)
    ) {
      clearRemoteBrowserPendingInitialOpen(pageId)
    }
  }
}

function setPending(pageId: string, pending: Omit<PendingOpen, 'timer'>): void {
  const previous = pendingByPageId.get(pageId)
  if (previous) {
    clearTimeout(previous.timer)
  }
  pendingByPageId.set(pageId, { ...pending, timer: arm(pageId, pending.deadlineAt) })
  stopObserving ??= useAppStore.subscribe((state, prev) => {
    if (state.browserPagesByWorkspace !== prev.browserPagesByWorkspace) {
      observeHostReports()
    }
  })
  if (!previous) {
    notify()
  }
}

/** The page is opening the address it was created with; its blank first reports are not a New Tab. `local` marks a non-staged row this client just wrote with that address. */
export function markRemoteBrowserPendingInitialOpen(
  pageId: string,
  origin: 'staged' | 'local' = 'staged'
): void {
  setPending(pageId, {
    deadlineAt: Date.now() + UNSETTLED_CEILING_MS,
    settled: false,
    localRow:
      origin === 'local' ? findPage(useAppStore.getState().browserPagesByWorkspace, pageId) : null
  })
}

/** Create and its follow-up goto answered; the host now has a bounded window to report the first load. */
export function settleRemoteBrowserPendingInitialOpen(pageId: string | undefined): void {
  const id = pageId && currentPageId(pageId)
  const pending = id ? pendingByPageId.get(id) : undefined
  if (id && pending) {
    clearTimeout(pending.timer)
    pending.settled = true
    pending.deadlineAt = Date.now() + SETTLED_FALLBACK_MS
    pending.timer = arm(id, pending.deadlineAt)
  }
}

/** `followTransfer: false` clears only a mark still keyed by this page, leaving one it handed to another row. */
export function clearRemoteBrowserPendingInitialOpen(
  pageId: string | undefined,
  options: { followTransfer?: boolean } = {}
): void {
  if (!pageId) {
    return
  }
  const id = options.followTransfer === false ? pageId : currentPageId(pageId)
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
    markRemoteBrowserPendingInitialOpen(pageId, 'local')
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
  markRemoteBrowserPendingInitialOpen(pageId, 'local')
  try {
    const created = await create()
    settleRemoteBrowserPendingInitialOpen(pageId)
    return created
  } catch (error) {
    clearRemoteBrowserPendingInitialOpen(pageId)
    throw error
  }
}

/** The owner-pinned goto that follows a blank create: its answer settles the open, its failure ends it. */
export function followRemoteBrowserInitialOpenGoto<T>(
  pageId: string | undefined,
  goto: Promise<T>
): Promise<T> {
  return goto.then(
    (result) => {
      settleRemoteBrowserPendingInitialOpen(pageId)
      return result
    },
    (error: unknown) => {
      clearRemoteBrowserPendingInitialOpen(pageId)
      throw error
    }
  )
}

/** A staging row replaced by the host's row for the same page; the open keeps its deadline there, and settle or clear on the old id follow it. */
export function transferRemoteBrowserPendingInitialOpen(
  fromPageId: string,
  toPageId: string
): void {
  const pending = pendingByPageId.get(fromPageId)
  if (!pending || fromPageId === toPageId) {
    return
  }
  clearRemoteBrowserPendingInitialOpen(fromPageId, { followTransfer: false })
  const toPage = findPage(useAppStore.getState().browserPagesByWorkspace, toPageId)
  // A destination that already shows a committed address has nothing left to open.
  if (pending.deadlineAt <= Date.now() || (toPage && !isBlankBrowserUrl(toPage.url))) {
    return
  }
  setPending(toPageId, { deadlineAt: pending.deadlineAt, settled: pending.settled, localRow: null })
  movedPageIds.set(fromPageId, toPageId)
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
