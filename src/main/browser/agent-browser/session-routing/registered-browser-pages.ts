import type { WebContents } from 'electron'
import type { BrowserManager } from '../../guest-lifecycle/manager/browser-manager'
import type { BrowserPopupPage } from '../../guest-lifecycle/popups/browser-popup-ownership'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import { pageUnavailableError } from '../helper-process/agent-browser-command-errors'
import {
  toBrowserAuthNoticeProfile,
  type BrowserAuthNoticeProfile
} from '../observation/browser-auth-notice'
import { ORCA_TAB_SESSION_PREFIX } from '../session-lifecycle/agent-browser-session-name'
import type { ResolvedBrowserCommandTarget } from './agent-browser-command-target'

/** Finds the pages and popups agents can use, and their live guests. */
export class RegisteredBrowserPages {
  constructor(
    private readonly browserManager: Pick<
      BrowserManager,
      | 'getInFlightNavigationUrl'
      | 'getPopupPages'
      | 'getSessionProfileIdForTab'
      | 'getTabIdForWebContentsId'
      | 'getWebContentsIdByTabId'
      | 'getWorktreeIdForTab'
    >
  ) {}

  getWebContents(webContentsId: number): WebContents | null {
    try {
      const { webContents } = require('electron')
      const target = webContents.fromId(webContentsId)
      return target && !target.isDestroyed() ? target : null
    } catch {
      return null
    }
  }

  requireTargetWebContents(target: ResolvedBrowserCommandTarget): WebContents {
    const wc = this.getWebContents(target.webContentsId)
    if (!wc || wc.isDestroyed()) {
      throw pageUnavailableError(`${ORCA_TAB_SESSION_PREFIX}${target.browserPageId}`)
    }
    return wc
  }

  /** The committed URL, then the target of a main-frame navigation that will replace its document. */
  livePageUrls(target: ResolvedBrowserCommandTarget): string[] {
    const wc = this.requireTargetWebContents(target)
    const inFlightUrl = this.browserManager.getInFlightNavigationUrl(wc)
    return inFlightUrl === null ? [wc.getURL()] : [wc.getURL(), inFlightUrl]
  }

  resolveTabIdSafe(webContentsId: number): string | null {
    return (
      this.browserManager.getTabIdForWebContentsId(webContentsId) ??
      this.findPopupPage(webContentsId)?.browserPageId ??
      null
    )
  }

  findPopupPage(webContentsId: number): BrowserPopupPage | undefined {
    return this.browserManager
      .getPopupPages()
      .find((popup) => popup.webContentsId === webContentsId)
  }

  getRegisteredPageWebContentsId(browserPageId: string, worktreeId?: string): number | undefined {
    const tabs = this.browserManager.getWebContentsIdByTabId()
    const webContentsId = tabs.get(browserPageId)
    if (webContentsId !== undefined) {
      return !worktreeId || this.browserManager.getWorktreeIdForTab(browserPageId) === worktreeId
        ? webContentsId
        : undefined
    }
    const popup = this.browserManager
      .getPopupPages()
      .find((page) => page.browserPageId === browserPageId)
    return popup &&
      tabs.has(popup.openerBrowserPageId) &&
      (!worktreeId ||
        this.browserManager.getWorktreeIdForTab(popup.openerBrowserPageId) === worktreeId)
      ? popup.webContentsId
      : undefined
  }

  registeredTabsWithoutPopups(worktreeId?: string): Map<string, number> {
    const tabs = new Map<string, number>()
    for (const [tabId, wcId] of this.browserManager.getWebContentsIdByTabId()) {
      if (!worktreeId || this.browserManager.getWorktreeIdForTab(tabId) === worktreeId) {
        tabs.set(tabId, wcId)
      }
    }
    return tabs
  }

  getRegisteredTabs(
    worktreeId?: string,
    popupPages = this.browserManager.getPopupPages()
  ): Map<string, number> {
    const tabs = this.registeredTabsWithoutPopups(worktreeId)
    // Popups list after the tabs and share their opener's scope.
    for (const popup of popupPages) {
      if (tabs.has(popup.openerBrowserPageId)) {
        tabs.set(popup.browserPageId, popup.webContentsId)
      }
    }
    return tabs
  }

  /** Tab list results omit workspace ownership. */
  tabWorktreeIds(): (string | undefined)[] {
    return [...this.getRegisteredTabs(undefined)].map(([tabId]) =>
      this.browserManager.getWorktreeIdForTab(tabId)
    )
  }

  resolveAuthNoticeProfile(browserPageId: string): BrowserAuthNoticeProfile {
    const rawProfileId = this.browserManager.getSessionProfileIdForTab(browserPageId)
    const profile =
      browserSessionRegistry.getProfile(rawProfileId ?? 'default') ??
      browserSessionRegistry.getDefaultProfile()
    return toBrowserAuthNoticeProfile(profile)
  }
}
