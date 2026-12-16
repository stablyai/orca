// A local tab opened for a request sends its page's first address only once its opener kept it and
// the request still holds then; a newer request or a close before that closes it unsent.

import { ORCA_BROWSER_BLANK_URL } from '../../../../../../shared/browser/browser-blank-page'
import type { BrowserPage } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  admitBrowserPageMount,
  endBrowserPageHold,
  holdBrowserPageMount,
  releaseBrowserPageMount
} from '@/components/browser-pane/host-guest/retention/browser-page-mount-admission'
import { subscribeLinkOpenRequests } from '@/lib/links/link-open-request'
import {
  afterPendingEntityTabs,
  hasPendingEntityTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { BrowserSliceGet } from '../browser-slice-contract'

type Publication = {
  get: BrowserSliceGet
  worktreeId: string
  tabId: string
  pageId: string
  url: string
  isCurrentRequest: (() => boolean) | undefined
  /** opening: main has not answered; ready: kept, before its webview; ending: closing unsent. */
  phase: 'opening' | 'ready' | 'ending'
  stopWatching: () => void
}

const publications = new Map<string, Publication>()

function pageUrl(p: Publication): string | undefined {
  return p.get().browserPagesByWorkspace[p.tabId]?.find((page) => page.id === p.pageId)?.url
}

/** Not closing, and its request still holds: the tab may still take the selection. */
function isWanted(p: Publication): boolean {
  return p.phase !== 'ending' && p.isCurrentRequest?.() !== false
}

/** Someone moved the page to another address, so the tab stays whatever its request, unselected. */
function movedAway(p: Publication): boolean {
  const url = pageUrl(p)
  return p.phase !== 'ending' && url !== undefined && url !== p.url
}

function end(p: Publication): void {
  publications.delete(p.pageId)
  p.stopWatching()
  const url = pageUrl(p)
  // A refused close leaves a usable tab that does not load the request's address by itself.
  if (url === p.url) {
    p.get().setBrowserPageUrl(p.pageId, ORCA_BROWSER_BLANK_URL)
  }
  endBrowserPageHold(p.pageId)
  if (url !== undefined) {
    admitBrowserPageMount(p.pageId)
  }
}

function discard(p: Publication, closeTab: boolean): void {
  if (p.phase === 'ending') {
    return
  }
  p.phase = 'ending'
  releaseBrowserPageMount(p.pageId)
  if (closeTab) {
    p.get().closeBrowserTab(p.tabId, { reason: 'cleanup' })
  }
  // The hold outlives main's answer to the close, so its frame never shows the page attached.
  const settle = (): void => {
    if (hasPendingEntityTab(p.worktreeId, p.tabId)) {
      afterPendingEntityTabs(p.worktreeId, p.tabId, settle)
    } else {
      end(p)
    }
  }
  settle()
}

function claimAttach(p: Publication): boolean {
  if (p.phase === 'opening') {
    return false
  }
  if (isWanted(p) || movedAway(p)) {
    publications.delete(p.pageId)
    p.stopWatching()
    return true
  }
  discard(p, true)
  return false
}

/** Holds a new local tab's page for its opener; returns whether the tab may still take the
 *  selection. */
export function holdBrowserTabPublication(
  get: BrowserSliceGet,
  worktreeId: string,
  tabId: string,
  page: BrowserPage,
  isCurrentRequest: (() => boolean) | undefined
): () => boolean {
  const p: Publication = {
    get,
    worktreeId,
    tabId,
    pageId: page.id,
    url: page.url,
    isCurrentRequest,
    phase: 'opening',
    stopWatching: () => {}
  }
  publications.set(page.id, p)
  if (isCurrentRequest) {
    // Until it opened (opening), its opener checks the request itself.
    p.stopWatching = subscribeLinkOpenRequests(isCurrentRequest, () => {
      if (p.phase === 'ready' && !movedAway(p)) {
        discard(p, true)
      }
    })
  }
  holdBrowserPageMount(page.id, () => claimAttach(p))
  return () => isWanted(p)
}

/** The opener's answer once main answered: lets a drawn, wanted or moved page attach, or closes
 *  the tab. False when this page holds nothing, so the opener closes the tab as before. */
export function settleBrowserTabPublication(pageId: string, keep: boolean): boolean {
  const p = publications.get(pageId)
  if (!p) {
    return false
  }
  if (p.phase === 'opening') {
    if (movedAway(p) || (keep && isWanted(p) && pageUrl(p) !== undefined)) {
      p.phase = 'ready'
      admitBrowserPageMount(pageId)
    } else {
      discard(p, true)
    }
  }
  return true
}

export function isBrowserTabPublicationWanted(pageId: string): boolean {
  const p = publications.get(pageId)
  return !p || isWanted(p)
}

/** Whether this browser tab still holds a page that never got its address. */
export function isBrowserTabUnpublished(tabId: string): boolean {
  return [...publications.values()].some((p) => p.tabId === tabId)
}

/** The tab closing or the page going away (by tab or page id): it never gets its address, and the
 *  close already asked for stays the only one. */
export function abandonBrowserTabPublication(id: string): void {
  for (const p of publications.values()) {
    if (p.tabId === id || p.pageId === id) {
      discard(p, false)
    }
  }
}
