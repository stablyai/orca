/// <reference types="chrome" />
import { redactKagiSessionToken } from '../../../../shared/browser/navigation/browser-url'
import { webContents } from 'electron'
// oxlint-disable-next-line import/no-cycle -- browser subsystem singleton hub (browserManager); breaking it needs DI and test-mock updates, left for a human
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import { closeBrowserTabInRenderer } from '../../../runtime/browser/tabs/browser-tab-renderer-close'
import { activateBrowserTabInRenderer } from '../../../runtime/browser/tabs/browser-tab-renderer-activate'
import { emitBrowserExtensionEvent } from '../api-runtime/browser-extension-api-host'
import { syncBrowserExtensionActiveTabs } from '../api-runtime/browser-extension-contexts'
import {
  BrowserExtensionApiError,
  type BrowserExtensionCaller
} from '../api-runtime/browser-extension-namespace-registry'
import { closeBrowserExtensionPopup } from '../actions/browser-extension-popup-host'
import { isBrowserExtensionSupportEnabled } from '../browser-extension-support'
// oxlint-disable-next-line import/no-cycle -- browser subsystem singleton hub (browserManager); breaking it needs DI and test-mock updates, left for a human
import { findDiscardedBrowserTabForPage } from './browser-extension-discarded-tabs'
import { isBrowserExtensionSidePanelGuest } from '../side-panel/browser-extension-side-panel-guests'
import { getBrowserExtensionTabGroupId } from './browser-extension-tab-groups'
import { canExtensionSeeTabUrl } from '../permissions/browser-extension-tab-url-access'
import {
  WINDOW_ID_CURRENT,
  getBrowserExtensionMainWindow,
  getBrowserExtensionWindow,
  getLastFocusedBrowserExtensionWindowId,
  getPopoutWindowForWebContents,
  listPopoutWindowsInSession,
  presentBrowserExtensionWindow,
  type BrowserExtensionWindowEntry
} from './browser-extension-window-model'

/**
 * Chrome tab id = the guest webContents id, which keeps Electron's own tabs.sendMessage and
 * scripting consistent. Every Orca browser tab sits in the main window; a popout is a window
 * holding exactly one tab (its page).
 */
export type BrowserExtensionTabEntry = {
  contents: Electron.WebContents
  windowId: number
  windowType: 'normal' | 'popup'
  index: number
  active: boolean
}

let activeBrowserPageId: string | null = null
let lastActivatedTabId: number | null = null

export function getActiveBrowserPageId(): string | null {
  return activeBrowserPageId
}

function liveContents(id: number | null | undefined): Electron.WebContents | null {
  const contents = id == null ? undefined : webContents.fromId(id)
  return contents && !contents.isDestroyed() ? contents : null
}

/** Fed by the renderer's browser:activeTabChanged; the single answer to `active: true`. */
export function recordActiveBrowserPage(browserPageId: string): void {
  const pageChanged = browserPageId !== activeBrowserPageId
  activeBrowserPageId = browserPageId
  if (!isBrowserExtensionSupportEnabled()) {
    return
  }
  if (pageChanged) {
    // Why: Chrome's action popup belongs to the tab it opened on.
    closeBrowserExtensionPopup()
  }
  // Push active-tab changes to every session before tabs.onActivated (including cleared/other-profile sessions).
  syncBrowserExtensionActiveTabs()
  const tabId = getActiveBrowserTabId()
  const windowId = getBrowserExtensionMainWindow()?.id
  if (tabId === null || tabId === lastActivatedTabId) {
    return
  }
  lastActivatedTabId = tabId
  if (windowId !== undefined) {
    const sess =
      liveContents(tabId)?.session ?? findDiscardedBrowserTabForPage(browserPageId)?.session
    emitBrowserExtensionEvent({ session: sess }, 'tabs', 'onActivated', [{ tabId, windowId }])
  }
}

/** A discarded active tab loaded under a new id; Chrome announces that as onReplaced, not onActivated. */
export function replaceActivatedBrowserTabId(removedTabId: number, addedTabId: number): void {
  if (lastActivatedTabId === removedTabId) {
    lastActivatedTabId = addedTabId
  }
}

/**
 * Live tab ids currently `active: true` in `sess`: the main window's live active tab when it
 * belongs to `sess`, plus every open popout window in `sess` (each popout holds one active tab).
 * Reads only the live guest map (never discarded saved-session scans).
 */
export function getActiveBrowserExtensionTabIds(sess: Electron.Session): number[] {
  const ids = new Set<number>()
  if (getBrowserExtensionMainWindow() && activeBrowserPageId) {
    const mainTabId = browserManager.getGuestWebContentsId(activeBrowserPageId)
    const mainContents = liveContents(mainTabId)
    if (mainContents && mainContents.session === sess) {
      ids.add(mainContents.id)
    }
  }
  for (const popout of listPopoutWindowsInSession(sess)) {
    if (popout.webContents.isDestroyed()) {
      continue
    }
    ids.add(popout.webContents.id)
  }
  return [...ids]
}

/** The active page's tab: its guest, else (shown but not yet loaded) its discarded tab. */
export function getActiveBrowserTabId(): number | null {
  if (!activeBrowserPageId) {
    return null
  }
  return (
    liveContents(browserManager.getGuestWebContentsId(activeBrowserPageId))?.id ??
    findDiscardedBrowserTabForPage(activeBrowserPageId)?.tabId ??
    null
  )
}

export function mainWindowTabIds(): number[] {
  return [...browserManager.getWebContentsIdByTabId().values()].filter((id) => liveContents(id))
}

/** Reuse only within one synchronous tab enumeration. */
export function createBrowserExtensionTabResolver(
  mainTabIds?: readonly number[]
): (tabId: number) => BrowserExtensionTabEntry | null {
  let tabIndices: Map<number, number> | undefined
  let tabCount = 0
  let activeTabId: number | null | undefined
  return (tabId) => {
    const contents = liveContents(tabId)
    if (!contents || isBrowserExtensionSidePanelGuest(contents)) {
      return null
    }
    const popout = getPopoutWindowForWebContents(contents)
    if (popout) {
      return { contents, windowId: popout.id, windowType: 'popup', index: 0, active: true }
    }
    const mainWindow = getBrowserExtensionMainWindow()
    if (!mainWindow) {
      return null
    }
    if (!tabIndices) {
      const ids = mainTabIds ?? mainWindowTabIds()
      tabCount = ids.length
      tabIndices = new Map()
      for (const [index, id] of ids.entries()) {
        if (!tabIndices.has(id)) {
          tabIndices.set(id, index)
        }
      }
    }
    const index = tabIndices.get(tabId)
    // Why the host check: a page's first script runs before the renderer registers its guest.
    const isMainWindowGuest =
      contents.getType() === 'webview' && contents.hostWebContents === mainWindow.webContents
    if (index === undefined && !isMainWindowGuest) {
      return null
    }
    if (activeTabId === undefined) {
      activeTabId = getActiveBrowserTabId()
    }
    return {
      contents,
      windowId: mainWindow.id,
      windowType: 'normal',
      index: index ?? tabCount,
      active: tabId === activeTabId
    }
  }
}

export function resolveBrowserExtensionTab(tabId: number): BrowserExtensionTabEntry | null {
  return createBrowserExtensionTabResolver()(tabId)
}

/** Tabs an extension in this session can address: Orca tabs in the session plus its popouts. */
export function listBrowserExtensionTabs(sess: Electron.Session): BrowserExtensionTabEntry[] {
  const mainTabIds = mainWindowTabIds()
  const resolveTab = createBrowserExtensionTabResolver(mainTabIds)
  const ids = [
    ...mainTabIds,
    ...listPopoutWindowsInSession(sess).map((window) => window.webContents.id)
  ]
  return ids.flatMap((id) => {
    const entry = resolveTab(id)
    return entry && entry.contents.session === sess ? [entry] : []
  })
}

/** A tab the caller may touch: it must live in the caller's session. */
export function requireCallerTab(
  caller: BrowserExtensionCaller,
  tabId: number
): BrowserExtensionTabEntry {
  const entry = resolveBrowserExtensionTab(tabId)
  if (!entry || entry.contents.session !== caller.session) {
    throw new BrowserExtensionApiError(`No tab with id: ${tabId}.`)
  }
  return entry
}

export function resolveCallerWindowId(caller: BrowserExtensionCaller): number | null {
  if (caller.webContents) {
    const popout = getPopoutWindowForWebContents(caller.webContents)
    if (popout) {
      return popout.id
    }
    return getBrowserExtensionMainWindow()?.id ?? null
  }
  // Chrome: a background context's "current" window is the last focused one.
  return getLastFocusedBrowserExtensionWindowId(caller.session)
}

/** Resolves a Chrome windowId argument (WINDOW_ID_CURRENT included) or throws Chrome's error. */
export function requireCallerWindow(
  caller: BrowserExtensionCaller,
  windowId: number
): BrowserExtensionWindowEntry {
  const resolvedId = windowId === WINDOW_ID_CURRENT ? resolveCallerWindowId(caller) : windowId
  const entry = resolvedId === null ? null : getBrowserExtensionWindow(resolvedId, caller.session)
  if (!entry) {
    throw new BrowserExtensionApiError(`No window with id: ${windowId}.`)
  }
  return entry
}

/** The fields Orca owns; url/title come from Electron's native result or describeBrowserExtensionTab. */
function orcaTabFields(entry: BrowserExtensionTabEntry): chrome.tabs.Tab {
  const { contents } = entry
  return {
    id: contents.id,
    index: entry.index,
    windowId: entry.windowId,
    active: entry.active,
    highlighted: entry.active,
    selected: entry.active,
    pinned: false,
    discarded: false,
    autoDiscardable: true,
    incognito: false,
    groupId: getBrowserExtensionTabGroupId(contents.session, contents.id),
    status: contents.isLoading() ? 'loading' : 'complete',
    audible: contents.isCurrentlyAudible(),
    mutedInfo: { muted: contents.isAudioMuted() }
  }
}

export function describeBrowserExtensionTab(
  extension: Electron.Extension,
  entry: BrowserExtensionTabEntry
): chrome.tabs.Tab {
  const url = entry.contents.getURL()
  return {
    ...orcaTabFields(entry),
    ...(canExtensionSeeTabUrl(extension, entry.contents.session, url, entry.contents.id)
      ? {
          url: redactKagiSessionToken(url),
          title: redactKagiSessionToken(entry.contents.getTitle())
        }
      : {})
  }
}

/** Keeps Electron's native fields (url/title gated by its own permission check) and adds Orca's. */
export function mergeNativeTab(
  nativeTab: Record<string, unknown>,
  entry: BrowserExtensionTabEntry
): chrome.tabs.Tab {
  const native: Partial<chrome.tabs.Tab> = {}
  const keys = ['url', 'title', 'favIconUrl', 'lastAccessed', 'audible', 'mutedInfo'] as const
  for (const key of keys) {
    if (nativeTab[key] !== undefined) {
      const value = nativeTab[key]
      const safeValue =
        ['url', 'title', 'favIconUrl'].includes(key) && typeof value === 'string'
          ? redactKagiSessionToken(value)
          : value
      Object.assign(native, { [key]: safeValue })
    }
  }
  return { ...orcaTabFields(entry), ...native }
}

/** Closes through Orca's close path (pinned-tab guard included); popout tabs close their window. */
export async function closeBrowserExtensionTab(entry: BrowserExtensionTabEntry): Promise<void> {
  const popout = getPopoutWindowForWebContents(entry.contents)
  if (popout) {
    popout.close()
    return
  }
  const browserPageId = browserManager.getTabIdForWebContentsId(entry.contents.id)
  const mainWindow = getBrowserExtensionMainWindow()
  if (!browserPageId || !mainWindow) {
    throw new BrowserExtensionApiError(`No tab with id: ${entry.contents.id}.`)
  }
  await closeBrowserTabInRenderer(mainWindow.id, browserPageId, undefined, {
    allowClientHosted: true
  })
}

/** tabs.update({active}): Orca tabs activate through the renderer's tab model; a popout's tab is its window. */
export async function activateBrowserExtensionTab(entry: BrowserExtensionTabEntry): Promise<void> {
  const popout = getPopoutWindowForWebContents(entry.contents)
  if (popout) {
    presentBrowserExtensionWindow(popout, 'focused')
    return
  }
  const browserPageId = browserManager.getTabIdForWebContentsId(entry.contents.id)
  const mainWindow = getBrowserExtensionMainWindow()
  if (!browserPageId || !mainWindow) {
    throw new BrowserExtensionApiError(`No tab with id: ${entry.contents.id}.`)
  }
  await activateBrowserTabInRenderer(mainWindow.id, browserPageId)
}
