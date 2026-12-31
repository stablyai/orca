/// <reference types="chrome" />
import { FIRST_DISCARDED_BROWSER_TAB_ID } from '#shared/browser/extensions/browser-extension-channels'
import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import { activateBrowserTabInRenderer } from '../../../runtime/browser/tabs/browser-tab-renderer-activate'
import { closeBrowserTabInRenderer } from '../../../runtime/browser/tabs/browser-tab-renderer-close'
import { BrowserExtensionApiError } from '../api-runtime/browser-extension-namespace-registry'
import {
  listDiscardedBrowserTabs,
  type DiscardedBrowserTab
} from './browser-extension-discarded-tabs'
import { getActiveBrowserTabId, mainWindowTabIds } from './browser-extension-tab-model'
import { canExtensionSeeTabUrl } from '../permissions/browser-extension-tab-url-access'
import { getBrowserExtensionMainWindow } from './browser-extension-window-model'

/** A discarded tab sits in the main window after every loaded one. */
export type BrowserExtensionDiscardedTabEntry = {
  tab: DiscardedBrowserTab
  windowId: number
  index: number
  active: boolean
}

export function listBrowserExtensionDiscardedTabs(
  sess: Electron.Session
): BrowserExtensionDiscardedTabEntry[] {
  const mainWindow = getBrowserExtensionMainWindow()
  if (!mainWindow) {
    return []
  }
  const loadedCount = mainWindowTabIds().length
  const activeId = getActiveBrowserTabId()
  return listDiscardedBrowserTabs().flatMap((tab, offset) =>
    tab.session === sess
      ? [
          {
            tab,
            windowId: mainWindow.id,
            index: loadedCount + offset,
            active: tab.tabId === activeId
          }
        ]
      : []
  )
}

export function findBrowserExtensionDiscardedTab(
  sess: Electron.Session,
  tabId: number
): BrowserExtensionDiscardedTabEntry | null {
  return tabId < FIRST_DISCARDED_BROWSER_TAB_ID
    ? null
    : (listBrowserExtensionDiscardedTabs(sess).find((entry) => entry.tab.tabId === tabId) ?? null)
}

export function describeBrowserExtensionDiscardedTab(
  extension: Electron.Extension,
  entry: BrowserExtensionDiscardedTabEntry
): chrome.tabs.Tab {
  const { tab, active } = entry
  return {
    id: tab.tabId,
    index: entry.index,
    windowId: entry.windowId,
    active,
    highlighted: active,
    selected: active,
    pinned: false,
    discarded: true,
    autoDiscardable: true,
    incognito: false,
    groupId: -1,
    status: 'unloaded',
    audible: false,
    mutedInfo: { muted: false },
    ...(canExtensionSeeTabUrl(extension, tab.session, tab.url, tab.tabId)
      ? { url: redactKagiSessionToken(tab.url), title: redactKagiSessionToken(tab.title) }
      : {})
  }
}

function requireMainWindow(entry: BrowserExtensionDiscardedTabEntry): Electron.BrowserWindow {
  const mainWindow = getBrowserExtensionMainWindow()
  if (!mainWindow) {
    throw new BrowserExtensionApiError(`No tab with id: ${entry.tab.tabId}.`)
  }
  return mainWindow
}

/** Showing the page mounts its guest, which loads it; the tab then reports onReplaced. */
export async function activateBrowserExtensionDiscardedTab(
  entry: BrowserExtensionDiscardedTabEntry
): Promise<void> {
  await activateBrowserTabInRenderer(requireMainWindow(entry).id, entry.tab.browserPageId)
}

export async function closeBrowserExtensionDiscardedTab(
  entry: BrowserExtensionDiscardedTabEntry
): Promise<void> {
  await closeBrowserTabInRenderer(requireMainWindow(entry).id, entry.tab.browserPageId, undefined)
}
