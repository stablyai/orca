import { webContents } from 'electron'
import '../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import { parseChromeExtensionUrl } from '../../../../shared/browser/extensions/browser-extension-url'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import { closeBrowserTabInRenderer } from '../../../runtime/browser/tabs/browser-tab-renderer-close'
import { createBrowserTabInRenderer } from '../../../runtime/browser/tabs/browser-tab-renderer-create'
import { waitForTabRegistration } from '../../../ipc/browser/browser-tab-registration-wait'
import { BrowserExtensionApiError } from '../api-runtime/browser-extension-namespace-registry'
import {
  getBrowserExtensionProfile,
  getBrowserExtensionSessionForProfile
} from '../profile-sessions/browser-extension-session-loader'
import { whenBrowserMainWindowReady } from '../../guest-lifecycle/browser-main-window-readiness'
import { getActiveBrowserPageId } from './browser-extension-tab-model'
import {
  browserExtensionTabTarget,
  resolveSessionSourcePageId
} from './browser-extension-tab-target'

/** How long an extension's new tab waits for Orca's window and its restored workspaces. */
const MAIN_WINDOW_WAIT_MS = 30_000

export type BrowserExtensionTabOpenPlacement = {
  active: boolean
  worktreeId?: string
  sourcePageId?: string
}

function liveContents(id: number | null | undefined): Electron.WebContents | null {
  const contents = id == null ? undefined : webContents.fromId(id)
  return contents && !contents.isDestroyed() ? contents : null
}

function liveGuestForPage(pageId: string): Electron.WebContents | null {
  return liveContents(browserManager.getGuestWebContentsId(pageId))
}

/**
 * The workspace this profile's tabs were last used in: the active page's, else any open tab's.
 * Used only when no workspace is active, so an extension tab still has somewhere to go.
 */
export function recentWorktreeIdForBrowserProfile(profileId: string): string | undefined {
  const sess = getBrowserExtensionSessionForProfile(profileId)
  if (!sess) {
    return undefined
  }
  const activePageId = getActiveBrowserPageId()
  const pageIds = [
    ...(activePageId ? [activePageId] : []),
    ...browserManager.getWebContentsIdByTabId().keys()
  ]
  for (const pageId of pageIds) {
    const contents = liveGuestForPage(pageId)
    const worktreeId = browserManager.getWorktreeIdForTab(pageId)
    if (contents?.session === sess && worktreeId) {
      return worktreeId
    }
  }
  return undefined
}

/** Picks a live This-device page in this route profile's session: caller/opener, active, then any. */
export function resolveClientHostedSourcePageIdForBrowserProfile(
  profileId: string,
  preferredPageId?: string
): string | undefined {
  const sess = getBrowserExtensionSessionForProfile(profileId)
  if (!sess) {
    return undefined
  }
  const candidates = [
    preferredPageId,
    getActiveBrowserPageId(),
    ...browserManager.getWebContentsIdByTabId().keys()
  ]
  return resolveSessionSourcePageId(sess, candidates, liveGuestForPage)
}

/** Opens a tab through Orca's renderer-owned tab path, in the caller's browser profile. */
export async function openBrowserExtensionTab(
  browserProfileId: string,
  url: string,
  placement: BrowserExtensionTabOpenPlacement
): Promise<number> {
  const profile = getBrowserExtensionProfile(browserProfileId)
  // Why wait: extensions open tabs as they load (onInstalled), before Orca's window can take them.
  const mainWindow = profile ? await whenBrowserMainWindowReady(MAIN_WINDOW_WAIT_MS) : null
  if (!mainWindow || !profile) {
    throw new BrowserExtensionApiError('Quibo has no window to open a tab in')
  }
  const target = browserExtensionTabTarget(profile, placement, {
    recentWorktreeId: recentWorktreeIdForBrowserProfile,
    resolveClientHostedSourcePageId: resolveClientHostedSourcePageIdForBrowserProfile
  })
  if (target.kind === 'client-hosted') {
    return openClientHostedExtensionTab(
      mainWindow.id,
      profile.id,
      target.sourcePageId,
      url,
      placement
    )
  }
  const { browserPageId } = await createBrowserTabInRenderer(
    { getAuthoritativeWindowId: () => mainWindow.id },
    url,
    target.worktreeId,
    target.profileId,
    target.partition,
    placement.active,
    undefined,
    target.fallbackWorktreeId
  )
  await waitForTabRegistration(browserPageId)
  const tabId = browserManager.getGuestWebContentsId(browserPageId)
  if (tabId === null) {
    throw new BrowserExtensionApiError('The new tab did not finish opening')
  }
  return tabId
}

async function openClientHostedExtensionTab(
  mainWindowId: number,
  profileId: string,
  sourcePageId: string,
  url: string,
  placement: BrowserExtensionTabOpenPlacement
): Promise<number> {
  const sess = getBrowserExtensionSessionForProfile(profileId)
  if (!sess) {
    throw new BrowserExtensionApiError('This remote browser session is no longer active')
  }
  // Why 'about:blank' on the wire: the paired server skips its extra navigate command and never
  // receives or drives chrome-extension:// URLs; this desktop loads the extension page locally.
  const extensionUrl = parseChromeExtensionUrl(url)
  if (extensionUrl && !sess.extensions.getExtension(extensionUrl.extensionId)) {
    throw new BrowserExtensionApiError(`Cannot open URL: ${url}`)
  }
  const serverUrl = extensionUrl || url === ORCA_BROWSER_BLANK_URL ? 'about:blank' : url
  const { browserPageId } = await createBrowserTabInRenderer(
    { getAuthoritativeWindowId: () => mainWindowId },
    serverUrl,
    undefined,
    undefined,
    undefined,
    placement.active,
    undefined,
    undefined,
    undefined,
    sourcePageId
  )
  try {
    await waitForTabRegistration(browserPageId)
    const tabId = browserManager.getGuestWebContentsId(browserPageId)
    const guest = liveContents(tabId)
    if (tabId === null || !guest || guest.session !== sess) {
      throw new BrowserExtensionApiError(
        'The new tab did not finish opening in this browser session'
      )
    }
    if (extensionUrl) {
      if (!sess.extensions.getExtension(extensionUrl.extensionId)) {
        throw new BrowserExtensionApiError(`Cannot open URL: ${url}`)
      }
      void guest.loadURL(extensionUrl.url).catch(() => {})
    }
    return tabId
  } catch (error) {
    // Tear down the already-materialized remote tab so failed opens never leave an orphan behind.
    await closeBrowserTabInRenderer(mainWindowId, browserPageId, undefined, {
      allowClientHosted: true
    }).catch(() => {})
    throw error
  }
}
