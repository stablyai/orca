/// <reference types="chrome" />
import { webContents } from 'electron'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import {
  emitBrowserExtensionEvent,
  getBrowserExtensionProfileIdForSession
} from '../api-runtime/browser-extension-api-host'
import { syncBrowserExtensionActiveTabs } from '../api-runtime/browser-extension-contexts'
import { forgetBrowserExtensionActionTab } from '../actions/browser-extension-action-registry'
import { forgetSidePanelTabOptions } from '../side-panel/browser-extension-side-panel-options'
import {
  closeBrowserExtensionSidePanelsForTab,
  publishBrowserExtensionSidePanels
} from '../side-panel/browser-extension-side-panel-host'
import { revokeBrowserExtensionActiveTab } from '../permissions/browser-extension-active-tab'
import { forgetBrowserExtensionInsertedCssForTab } from '../api/scripting-active-tab'
import {
  assignDiscardedBrowserTabId,
  emitDiscardedBrowserTabRemoved,
  noteBrowserPageGuestGone,
  takeDiscardedBrowserTabId
} from './browser-extension-discarded-tabs'
import { consumeBrowserPageGuestEvicting } from './browser-extension-unloaded-pages'
import { isBrowserExtensionSupportEnabled } from '../browser-extension-support'
import { whenBrowserExtensionsReadyForPage } from '../profile-sessions/browser-extension-page-start'
import { canExtensionSeeTabUrl } from '../permissions/browser-extension-tab-url-access'
import {
  TAB_GROUP_ID_NONE,
  getBrowserExtensionTabGroupId,
  replaceBrowserExtensionGroupedTab,
  setBrowserExtensionTabGroup
} from './browser-extension-tab-groups'
import {
  describeBrowserExtensionTab,
  getActiveBrowserPageId,
  recordActiveBrowserPage,
  replaceActivatedBrowserTabId,
  resolveBrowserExtensionTab
} from './browser-extension-tab-model'
import { getBrowserExtensionMainWindow } from './browser-extension-window-model'

/** Tabs announced through onCreated or onReplaced, with their window, so onRemoved matches them. */
const announcedTabWindowIds = new Map<number, { windowId: number; isPopout: boolean }>()
/** Page guests that changed before their registration said which page (and tab) they are. */
const unannouncedChanges = new Set<number>()
const pageIdByTabId = new Map<number, string>()

/** A page guest the renderer has not registered yet; it is announced on registration instead. */
function awaitsRegistration(contents: Electron.WebContents): boolean {
  return (
    contents.getType() === 'webview' &&
    browserManager.getTabIdForWebContentsId(contents.id) === null
  )
}

export function emitBrowserExtensionTabUpdated(
  contents: Electron.WebContents,
  changeInfo: chrome.tabs.TabChangeInfo
): void {
  const tabId = contents.id
  if (!announcedTabWindowIds.has(tabId)) {
    unannouncedChanges.add(tabId)
    return
  }
  emitBrowserExtensionEvent({ session: contents.session }, 'tabs', 'onUpdated', (extension) => {
    const entry = resolveBrowserExtensionTab(tabId)
    if (!entry) {
      return null
    }
    const canSee = canExtensionSeeTabUrl(extension, contents.session, contents.getURL(), tabId)
    const { url: _url, title: _title, ...visibleChange } = changeInfo
    if (!canSee && Object.keys(visibleChange).length === 0) {
      return null
    }
    return [
      tabId,
      canSee ? changeInfo : visibleChange,
      describeBrowserExtensionTab(extension, entry)
    ]
  })
}

/** Records the tab as announced; false when it is no tab or already was announced. */
function markAnnounced(contents: Electron.WebContents): boolean {
  const entry = resolveBrowserExtensionTab(contents.id)
  if (!entry || announcedTabWindowIds.has(contents.id)) {
    return false
  }
  announcedTabWindowIds.set(contents.id, {
    windowId: entry.windowId,
    isPopout: entry.windowType === 'popup'
  })
  return true
}

function emitTabCreated(contents: Electron.WebContents): void {
  emitBrowserExtensionEvent({ session: contents.session }, 'tabs', 'onCreated', (extension) => {
    const current = resolveBrowserExtensionTab(contents.id)
    return current ? [describeBrowserExtensionTab(extension, current)] : null
  })
}

function announceTab(contents: Electron.WebContents): void {
  if (!awaitsRegistration(contents) && markAnnounced(contents)) {
    emitTabCreated(contents)
  }
}

/**
 * The renderer registered a page's guest. A page listed as a discarded tab is that tab reloaded
 * under a new id (Chrome's onReplaced); any other page is a new tab.
 */
export function announceRegisteredBrowserExtensionTab(
  browserPageId: string,
  webContentsId: number
): void {
  const contents = webContents.fromId(webContentsId)
  if (!isBrowserExtensionSupportEnabled() || !contents || contents.isDestroyed()) {
    return
  }
  pageIdByTabId.set(webContentsId, browserPageId)
  // A profile's first tab registers before its extensions have loaded to hear about it.
  const starting = whenBrowserExtensionsReadyForPage(contents)
  if (starting) {
    void starting.then(() => {
      if (isBrowserExtensionSupportEnabled() && !contents.isDestroyed()) {
        announceRegisteredTab(contents, browserPageId)
      }
    })
  } else {
    announceRegisteredTab(contents, browserPageId)
  }
}

function announceRegisteredTab(contents: Electron.WebContents, browserPageId: string): void {
  const webContentsId = contents.id
  pageIdByTabId.set(webContentsId, browserPageId)
  const discarded = takeDiscardedBrowserTabId(browserPageId)
  const replaces = discarded?.session === contents.session
  if (discarded && !replaces) {
    // Loaded outside the session it was listed in, so that session's tab is simply gone.
    emitDiscardedBrowserTabRemoved(discarded)
  }
  if (discarded && replaces) {
    replaceActivatedBrowserTabId(discarded.tabId, webContentsId)
    replaceBrowserExtensionGroupedTab(contents.session, discarded.tabId, webContentsId, {
      targetWindowId: resolveBrowserExtensionTab(webContentsId)?.windowId,
      hasLiveTabInWindow: (memberTabId, windowId) =>
        resolveBrowserExtensionTab(memberTabId)?.windowId === windowId
    })
  }
  if (markAnnounced(contents)) {
    if (discarded && replaces) {
      emitBrowserExtensionEvent({ session: contents.session }, 'tabs', 'onReplaced', [
        webContentsId,
        discarded.tabId
      ])
    } else {
      emitTabCreated(contents)
    }
    if (unannouncedChanges.delete(webContentsId)) {
      emitBrowserExtensionTabUpdated(contents, {
        status: contents.isLoading() ? 'loading' : 'complete'
      })
    }
  }
  // Why: activeTabChanged can arrive before guest registration or extension startup finishes.
  if (getActiveBrowserPageId() === browserPageId) {
    recordActiveBrowserPage(browserPageId)
  }
}

/** tabs.onCreated / onUpdated / onRemoved for one tab webContents in an extension session. */
export function observeBrowserExtensionTabLifecycle(contents: Electron.WebContents): void {
  const tabId = contents.id
  const sess = contents.session
  const host = contents.getType() === 'webview' ? contents.hostWebContents : null
  contents.on('did-start-loading', () => {
    // Why the first load: a guest is a tab only once attached to Orca's window, and loads after that.
    announceTab(contents)
    emitBrowserExtensionTabUpdated(contents, { status: 'loading' })
  })
  contents.on('did-stop-loading', () =>
    emitBrowserExtensionTabUpdated(contents, { status: 'complete' })
  )
  contents.on('did-navigate', (_event, url) => {
    revokeBrowserExtensionActiveTab(tabId)
    forgetBrowserExtensionInsertedCssForTab(tabId)
    const profileId = getBrowserExtensionProfileIdForSession(sess)
    if (profileId) {
      forgetBrowserExtensionActionTab(profileId, tabId)
    }
    emitBrowserExtensionTabUpdated(contents, { url })
  })
  contents.on('render-process-gone', () => {
    revokeBrowserExtensionActiveTab(tabId)
    forgetBrowserExtensionInsertedCssForTab(tabId)
  })
  contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (isMainFrame) {
      emitBrowserExtensionTabUpdated(contents, { url })
    }
  })
  contents.on('page-title-updated', (_event, title) =>
    emitBrowserExtensionTabUpdated(contents, { title })
  )
  contents.once('destroyed', () => {
    const browserPageId =
      pageIdByTabId.get(tabId) ?? browserManager.getTabIdForWebContentsId(tabId) ?? undefined
    pageIdByTabId.delete(tabId)
    const main = getBrowserExtensionMainWindow()
    const secondaryHostClosing = Boolean(host?.isDestroyed?.() && main && main.webContents !== host)
    const evicted = Boolean(
      browserPageId && (consumeBrowserPageGuestEvicting(browserPageId) || secondaryHostClosing)
    )
    if (evicted && browserPageId) {
      const groupId = getBrowserExtensionTabGroupId(sess, tabId)
      if (groupId !== TAB_GROUP_ID_NONE) {
        const replacementId = browserManager.getGuestWebContentsId(browserPageId)
        const replacement =
          replacementId !== null && replacementId !== tabId
            ? webContents.fromId(replacementId)
            : undefined
        const liveReplacement =
          replacement && !replacement.isDestroyed() && replacement.session === sess
            ? replacement
            : undefined
        const targetTabId = liveReplacement
          ? liveReplacement.id
          : assignDiscardedBrowserTabId(browserPageId, sess).tabId
        const targetWindowId = liveReplacement
          ? resolveBrowserExtensionTab(liveReplacement.id)?.windowId
          : main?.id
        replaceBrowserExtensionGroupedTab(sess, tabId, targetTabId, {
          targetWindowId,
          hasLiveTabInWindow: (memberTabId, windowId) =>
            resolveBrowserExtensionTab(memberTabId)?.windowId === windowId
        })
        if (liveReplacement && announcedTabWindowIds.has(liveReplacement.id)) {
          emitBrowserExtensionTabUpdated(liveReplacement, { groupId })
        }
      }
    } else {
      setBrowserExtensionTabGroup(sess, tabId, TAB_GROUP_ID_NONE)
      if (browserPageId) {
        noteBrowserPageGuestGone(browserPageId)
      }
    }
    revokeBrowserExtensionActiveTab(tabId)
    forgetBrowserExtensionInsertedCssForTab(tabId)
    const profileId = getBrowserExtensionProfileIdForSession(sess)
    if (profileId) {
      forgetBrowserExtensionActionTab(profileId, tabId)
      if (forgetSidePanelTabOptions(profileId, tabId)) {
        publishBrowserExtensionSidePanels()
      }
    }
    closeBrowserExtensionSidePanelsForTab(tabId)
    unannouncedChanges.delete(tabId)
    syncBrowserExtensionActiveTabs(sess)
    // Why: only announced tabs; action popups and other extension windows are not tabs.
    const announced = announcedTabWindowIds.get(tabId)
    announcedTabWindowIds.delete(tabId)
    if (announced) {
      emitBrowserExtensionEvent({ session: sess }, 'tabs', 'onRemoved', [
        tabId,
        { windowId: announced.windowId, isWindowClosing: announced.isPopout }
      ])
    }
  })
}
