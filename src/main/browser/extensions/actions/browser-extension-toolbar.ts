import { recordBrowserExtensionUsed } from '../../../telemetry/browser-extensions-banner'
import { browserExtensionSourceProfileId } from '../profile-sessions/browser-extension-route-profiles'
import { webContents } from 'electron'
import { noteBrowserExtensionUserGesture } from '../permissions/browser-extension-user-gesture'
import type { BrowserExtensionActionResult } from '#shared/browser/extensions/browser-extension-types'
import {
  BROWSER_EXTENSION_TOOLBAR_CHANGED_CHANNEL,
  type BrowserExtensionAnchorRect,
  type BrowserExtensionToolbarAction,
  type BrowserExtensionToolbarState
} from '#shared/browser/extensions/browser-extension-toolbar-types'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import {
  emitBrowserExtensionEvent,
  getBrowserExtensionProfileIdForSession
} from '../api-runtime/browser-extension-api-host'
import { resolveActionIconDataUrl } from './browser-extension-action-icon'
import { grantBrowserExtensionActiveTab } from '../permissions/browser-extension-active-tab'
import {
  getBrowserExtensionActionState,
  observeBrowserExtensionActionSession,
  onBrowserExtensionActionsChanged
} from './browser-extension-action-registry'
import {
  browserExtensionColorToCss,
  iconFromPathSpec,
  localizeActionManifestString,
  manifestHasOptionsPage,
  readManifestActionDefaults
} from './browser-extension-action-state'
import { getBrowserExtensionInstallStore } from '../installation/browser-extension-install-store'
import { BrowserExtensionApiError } from '../api-runtime/browser-extension-namespace-registry'
import { toggleBrowserExtensionSidePanelFromAction } from '../side-panel/browser-extension-side-panel-open'
import {
  consumeBrowserExtensionPopupToggle,
  openBrowserExtensionPopup
} from './browser-extension-popup-host'
import {
  requestBrowserExtensionPopup,
  resolvePendingPopupRequest
} from './browser-extension-popup-request'
import {
  describeBrowserExtensionTab,
  getActiveBrowserTabId,
  recordActiveBrowserPage,
  resolveBrowserExtensionTab
} from '../tabs-and-windows/browser-extension-tab-model'
import { openBrowserExtensionTab } from '../tabs-and-windows/browser-extension-tab-open'
import { getPinnedBrowserExtensionIds } from './browser-extension-toolbar-pins'
import { getBrowserExtensionMainWindow } from '../tabs-and-windows/browser-extension-window-model'
import { sendToAllFullWindowsOrFallback } from '../../../window/app-window-routing'
import {
  parseChromeExtensionUrl,
  resolveBrowserExtensionRequestedUrl
} from '#shared/browser/extensions/browser-extension-url'
import { errorMessage } from '#shared/errors/error-message'

const TOOLBAR_CHANGED_DELAY_MS = 50

type ToolbarPage = {
  browserPageId: string
  contents: Electron.WebContents
  session: Electron.Session
  profileId: string
}

function liveContents(id: number | null): Electron.WebContents | null {
  const contents = id === null ? undefined : webContents.fromId(id)
  return contents && !contents.isDestroyed() ? contents : null
}

/** A browser page whose session runs extensions, else null. */
function resolveToolbarPage(browserPageId: string): ToolbarPage | null {
  const contents = liveContents(browserManager.getGuestWebContentsId(browserPageId))
  const profileId = contents ? getBrowserExtensionProfileIdForSession(contents.session) : null
  return contents && profileId
    ? { browserPageId, contents, session: contents.session, profileId }
    : null
}

async function describeToolbarAction(
  page: ToolbarPage,
  extension: Electron.Extension,
  pinned: ReadonlySet<string>
): Promise<BrowserExtensionToolbarAction> {
  const installed = getBrowserExtensionInstallStore().get(extension.id)
  const details = getBrowserExtensionActionState(page.profileId, extension).get(page.contents.id)
  const [name, title, iconDataUrl] = await Promise.all([
    installed
      ? Promise.resolve(installed.name)
      : localizeActionManifestString(extension, extension.name),
    localizeActionManifestString(extension, details.title),
    resolveActionIconDataUrl(extension.path, details.icon)
  ])
  return {
    extensionId: extension.id,
    name,
    title: title || name,
    iconDataUrl,
    badgeText: details.badgeText,
    badgeBackgroundColor: browserExtensionColorToCss(details.badgeBackgroundColor),
    badgeTextColor: browserExtensionColorToCss(details.badgeTextColor),
    enabled: details.enabled,
    hasPopup: details.popup !== '',
    pinned: pinned.has(extension.id),
    hasOptionsPage: manifestHasOptionsPage(extension),
    source: installed?.source ?? 'unpacked'
  }
}

/** Every enabled extension's button for one page, pinned ones first in pin order. */
export async function getBrowserExtensionToolbarState(
  browserPageId: string
): Promise<BrowserExtensionToolbarState | null> {
  const page = resolveToolbarPage(browserPageId)
  if (!page) {
    return null
  }
  observeBrowserExtensionActionSession(page.session)
  const pinOrder = getPinnedBrowserExtensionIds(page.profileId)
  const pinned = new Set(pinOrder)
  const actions = await Promise.all(
    page.session.extensions
      .getAllExtensions()
      .map((extension) => describeToolbarAction(page, extension, pinned))
  )
  const rank = (action: BrowserExtensionToolbarAction): number =>
    action.pinned ? pinOrder.indexOf(action.extensionId) : Number.MAX_SAFE_INTEGER
  actions.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
  return {
    profileId: page.profileId,
    browserProfileId: browserExtensionSourceProfileId(page.profileId),
    actions
  }
}

function openPopupForPage(
  page: ToolbarPage,
  extension: Electron.Extension,
  popupPath: string,
  anchor: BrowserExtensionAnchorRect
): void {
  openBrowserExtensionPopup({
    session: page.session,
    profileId: page.profileId,
    extensionId: extension.id,
    popupPath,
    anchor,
    openTab: (rawUrl) => {
      const resolved = resolveBrowserExtensionRequestedUrl(rawUrl, extension.id)
      if (resolved && (resolved.kind !== 'extension' || resolved.extensionId === extension.id)) {
        void openBrowserExtensionTab(page.profileId, resolved.url, {
          active: true,
          sourcePageId: page.browserPageId
        }).catch(() => {})
      }
    }
  })
  resolvePendingPopupRequest(page.profileId, extension.id)
}

/** An action event goes to whichever name the extension listens on: action (MV3) or browserAction. */
export function emitBrowserExtensionActionEvent(
  sess: Electron.Session,
  extensionId: string,
  event: string,
  args: unknown[]
): void {
  for (const namespace of ['action', 'browserAction']) {
    emitBrowserExtensionEvent({ session: sess, extensionId }, namespace, event, args)
  }
}

function emitActionClicked(
  sess: Electron.Session,
  extension: Electron.Extension,
  tabId: number
): void {
  const entry = resolveBrowserExtensionTab(tabId)
  const tab = entry ? describeBrowserExtensionTab(extension, entry) : undefined
  emitBrowserExtensionActionEvent(sess, extension.id, 'onClicked', tab ? [tab] : [])
}

/**
 * A toolbar click: show the popup (a second click closes it) or, with no popup, fire
 * action.onClicked with the page's tab. `popupOnly` is the answer to action.openPopup.
 */
export function activateBrowserExtensionAction(args: {
  browserPageId: string
  extensionId: string
  anchor: BrowserExtensionAnchorRect
  popupOnly: boolean
}): BrowserExtensionActionResult {
  try {
    const page = resolveToolbarPage(args.browserPageId)
    const extension = page?.session.extensions.getExtension(args.extensionId)
    if (!page || !extension) {
      throw new BrowserExtensionApiError('This extension is not on for this tab')
    }
    // Why: the clicked toolbar belongs to the page the user is on, even if no tab switch told
    // main yet (a tab restored at launch); the popup's tabs.query({active}) must find it.
    recordActiveBrowserPage(args.browserPageId)
    const details = getBrowserExtensionActionState(page.profileId, extension).get(page.contents.id)
    if (!args.popupOnly && consumeBrowserExtensionPopupToggle(page.profileId, extension.id)) {
      return { ok: true }
    }
    if (!details.enabled && !args.popupOnly) {
      return { ok: true }
    }
    if (
      !args.popupOnly &&
      toggleBrowserExtensionSidePanelFromAction(page.profileId, extension, page.contents.id)
    ) {
      recordBrowserExtensionUsed()
      return { ok: true }
    }
    if (!args.popupOnly) {
      noteBrowserExtensionUserGesture(page.session, extension.id)
      grantBrowserExtensionActiveTab(extension, page.contents.id)
    }
    if (details.popup !== '') {
      openPopupForPage(page, extension, details.popup, args.anchor)
    } else if (args.popupOnly) {
      throw new BrowserExtensionApiError('This extension has no popup')
    } else {
      emitActionClicked(page.session, extension, page.contents.id)
    }
    if (!args.popupOnly) {
      recordBrowserExtensionUsed()
    }
    return { ok: true }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

/**
 * The tab a shortcut pressed in `contents` acts on: that tab, else (an action popup) the active
 * page's, and only if it is in the same profile; the active page may be another profile's.
 */
function shortcutTabId(contents: Electron.WebContents): number | null {
  const tab = liveContents(
    resolveBrowserExtensionTab(contents.id)?.contents.id ?? getActiveBrowserTabId()
  )
  return tab && tab.session === contents.session ? tab.id : null
}

/** _execute_action: what clicking the extension's toolbar button does, from a keyboard command. */
export async function runBrowserExtensionToolbarAction(
  contents: Electron.WebContents,
  extension: Electron.Extension
): Promise<void> {
  const sess = contents.session
  const profileId = getBrowserExtensionProfileIdForSession(sess)
  const tabId = shortcutTabId(contents)
  if (!profileId || tabId === null) {
    return
  }
  const details = getBrowserExtensionActionState(profileId, extension).get(tabId)
  if (!details.enabled || toggleBrowserExtensionSidePanelFromAction(profileId, extension, tabId)) {
    return
  }
  grantBrowserExtensionActiveTab(extension, tabId)
  if (details.popup !== '') {
    await requestBrowserExtensionPopup(sess, extension.id, tabId)
    return
  }
  emitActionClicked(sess, extension, tabId)
}

const changedProfiles = new Set<string>()
let changedTimer: NodeJS.Timeout | null = null

/** Coalesces action changes (badges change per request on some extensions) into one repaint. */
export function installBrowserExtensionToolbarNotifications(): void {
  onBrowserExtensionActionsChanged((profileId) => {
    changedProfiles.add(profileId)
    changedTimer ??= setTimeout(() => {
      changedTimer = null
      const mainWindow = getBrowserExtensionMainWindow()
      for (const changed of changedProfiles) {
        sendToAllFullWindowsOrFallback(mainWindow, BROWSER_EXTENSION_TOOLBAR_CHANGED_CHANNEL, {
          profileId: changed
        })
      }
      changedProfiles.clear()
    }, TOOLBAR_CHANGED_DELAY_MS)
  })
}

/** The favicon for a tab showing an extension page: that extension's icon, as a data URL. */
export async function getBrowserExtensionPageIcon(browserPageId: string): Promise<string | null> {
  const contents = liveContents(browserManager.getGuestWebContentsId(browserPageId))
  const parsed = contents ? parseChromeExtensionUrl(contents.getURL()) : null
  const extension = parsed ? contents?.session.extensions.getExtension(parsed.extensionId) : null
  if (!extension) {
    return null
  }
  const defaults = readManifestActionDefaults(extension.manifest, extension.name)
  return resolveActionIconDataUrl(
    extension.path,
    iconFromPathSpec(extension.manifest?.icons) ?? defaults.icon
  )
}
