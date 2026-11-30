import { useCallback, useSyncExternalStore } from 'react'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../shared/browser/browser-blank-page'
import { normalizeBrowserNavigationUrl } from '../../../../../shared/browser/navigation/browser-url'
import { isBlankBrowserUrl } from '@/lib/browser/palette/browser-palette-search'
import { findPage } from '@/store/slices/browser/pages/browser-page-records'
import { isLocalBrowserViewportPresetWrite } from '@/store/slices/browser/pages/browser-page-viewport-actions'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'

// Why 60s: placement, create and the owner-pinned goto each wait up to 15s before the open settles.
const UNSETTLED_CEILING_MS = 60_000
// Why 20s: a settled open whose host never reports must not hide the New Tab page for good.
const SETTLED_FALLBACK_MS = 20_000

type PendingOpen = {
  owner: symbol
  timer: ReturnType<typeof setTimeout>
  deadlineAt: number
  /** The row this client wrote with the requested address; null when every non-staged report is the host's. */
  localRow: BrowserPage | null
}

const pendingByPageId = new Map<string, PendingOpen>()
// A replaced staging row's open continues on the row that replaced it.
const movedPageIds = new Map<string, string>()
const listeners = new Set<() => void>()
let stopObserving: (() => void) | null = null
let localLoadingPageId: string | undefined

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

function currentPageId(pageId: string): string {
  return movedPageIds.get(pageId) ?? pageId
}

function arm(pageId: string, pending: Omit<PendingOpen, 'timer'>): ReturnType<typeof setTimeout> {
  const { owner, deadlineAt } = pending
  return setTimeout(
    () => clearRemoteBrowserPendingInitialOpen(pageId, { owner }),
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

export function writeRemoteBrowserLocalLoading(pageId: string, write: () => void): void {
  // Store observers run synchronously inside the optimistic Reload write.
  const previous = localLoadingPageId
  localLoadingPageId = pageId
  try {
    write()
  } finally {
    localLoadingPageId = previous
  }
}

/** Ends an open on the host's first commit or failure, or when its page is gone; staged rows and our own writes do not count. */
function observeHostReports(state: AppState, prev: AppState): void {
  const pagesChanged = state.browserPagesByWorkspace !== prev.browserPagesByWorkspace
  for (const [pageId, pending] of pendingByPageId) {
    const handle = state.remoteBrowserPageHandlesByPageId[pageId]
    // Only a mark whose page or handle changed can have been answered.
    if (!pagesChanged && handle === prev.remoteBrowserPageHandlesByPageId[pageId]) {
      continue
    }
    const page = findPage(state.browserPagesByWorkspace, pageId)
    if (
      page &&
      pending.localRow &&
      page !== pending.localRow &&
      page.url === pending.localRow.url &&
      page.loadError === pending.localRow.loadError &&
      (isLocalBrowserViewportPresetWrite(page) ||
        (pageId === localLoadingPageId && page.loading !== pending.localRow.loading))
    ) {
      pending.localRow = page
    }
    if (
      !page ||
      page.loadError ||
      (handle?.staged !== true && !isBlankBrowserUrl(page.url) && page !== pending.localRow)
    ) {
      clearRemoteBrowserPendingInitialOpen(pageId)
    }
  }
}

function removePending(id: string, replacementId?: string): boolean {
  const pending = pendingByPageId.get(id)
  if (!pending) {
    return false
  }
  clearTimeout(pending.timer)
  pendingByPageId.delete(id)
  for (const [from, to] of movedPageIds) {
    if (to !== id) {
      continue
    }
    if (replacementId && from !== replacementId) {
      movedPageIds.set(from, replacementId)
    } else {
      movedPageIds.delete(from)
    }
  }
  if (pendingByPageId.size === 0) {
    stopObserving?.()
    stopObserving = null
  }
  return true
}

function setPending(pageId: string, pending: Omit<PendingOpen, 'timer'>): boolean {
  const previous = pendingByPageId.get(pageId)
  if (previous) {
    clearTimeout(previous.timer)
  }
  pendingByPageId.set(pageId, { ...pending, timer: arm(pageId, pending) })
  stopObserving ??= useAppStore.subscribe((state, prev) => {
    if (
      state.browserPagesByWorkspace !== prev.browserPagesByWorkspace ||
      state.remoteBrowserPageHandlesByPageId !== prev.remoteBrowserPageHandlesByPageId
    ) {
      observeHostReports(state, prev)
    }
  })
  return !previous
}

/** The page is opening the address it was created with; its blank first reports are not a New Tab. `local` marks a non-staged row this client just wrote with that address. */
export function markRemoteBrowserPendingInitialOpen(
  pageId: string,
  origin: 'staged' | 'local' = 'staged'
): symbol {
  const owner = Symbol()
  const added = setPending(pageId, {
    owner,
    deadlineAt: Date.now() + UNSETTLED_CEILING_MS,
    localRow:
      origin === 'local' ? findPage(useAppStore.getState().browserPagesByWorkspace, pageId) : null
  })
  if (added) {
    notify()
  }
  return owner
}

/** Create and its follow-up goto answered; the host now has a bounded window to report the first load. */
export function settleRemoteBrowserPendingInitialOpen(
  pageId: string | undefined,
  owner?: symbol
): void {
  const id = pageId && currentPageId(pageId)
  const pending = id ? pendingByPageId.get(id) : undefined
  if (id && pending && (owner === undefined || pending.owner === owner)) {
    clearTimeout(pending.timer)
    pending.deadlineAt = Date.now() + SETTLED_FALLBACK_MS
    pending.timer = arm(id, pending)
  }
}

/** `followTransfer: false` clears only a mark still keyed by this page, leaving one it handed to another row. */
export function clearRemoteBrowserPendingInitialOpen(
  pageId: string | undefined,
  options: { followTransfer?: boolean; owner?: symbol } = {}
): void {
  if (!pageId) {
    return
  }
  const id = options.followTransfer === false ? pageId : currentPageId(pageId)
  if (options.owner !== undefined && pendingByPageId.get(id)?.owner !== options.owner) {
    return
  }
  if (removePending(id)) {
    notify()
  }
}

/** A page created directly (not staged) whose host answered tabCreate before its first load commits. */
export function markSettledRemoteBrowserInitialOpen(pageId: string, url: string): void {
  if (isRemoteBrowserInitialOpenUrl(url)) {
    const owner = markRemoteBrowserPendingInitialOpen(pageId, 'local')
    settleRemoteBrowserPendingInitialOpen(pageId, owner)
  }
}

/** A create settles its own mark on success and clears it on cancellation or failure. */
export async function trackRemoteBrowserInitialOpen<T>(
  pageId: string,
  url: string,
  create: () => Promise<T | null>
): Promise<T | null> {
  if (!isRemoteBrowserInitialOpenUrl(url)) {
    return create()
  }
  const owner = markRemoteBrowserPendingInitialOpen(pageId, 'local')
  let result: T | null = null
  try {
    result = await create()
    return result
  } finally {
    if (result === null) {
      clearRemoteBrowserPendingInitialOpen(pageId, { owner })
    } else {
      settleRemoteBrowserPendingInitialOpen(pageId, owner)
    }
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
  const toPage = findPage(useAppStore.getState().browserPagesByWorkspace, toPageId)
  // A destination that already committed an address or failed has nothing left to open.
  if (
    pending.deadlineAt <= Date.now() ||
    toPage?.loadError ||
    (toPage && !isBlankBrowserUrl(toPage.url))
  ) {
    clearRemoteBrowserPendingInitialOpen(fromPageId, { followTransfer: false })
    return
  }
  // Set before removing the source so the observer stays subscribed across the move.
  setPending(toPageId, { owner: pending.owner, deadlineAt: pending.deadlineAt, localRow: null })
  removePending(fromPageId, toPageId)
  movedPageIds.set(fromPageId, toPageId)
  notify()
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
