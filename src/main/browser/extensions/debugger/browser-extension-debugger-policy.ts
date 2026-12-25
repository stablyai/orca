import { parseChromeExtensionUrl } from '#shared/browser/extensions/browser-extension-url'
import { isChromeWebStoreUrl } from '#shared/browser/extensions/browser-extension-webstore'
import { screenAgentCdpCommand } from '../../cdp/transport/cdp-agent-storage-wipe-guard'
import {
  filterAuthorizedDebuggerCookies,
  isAuthorizedDebuggerCookieUrl,
  isAuthorizedDebuggerSiteUrl,
  screenCookieCommand,
  screenStorageParameters
} from './browser-extension-debugger-site-data-policy'

/**
 * What an extension may reach through chrome.debugger. Electron's debugger is more trusted than
 * Chrome's extension client, so Chrome's limits have to be applied here.
 */

// Chrome's domain list for chrome.debugger, minus Tracing: from a page it records the whole browser.
const ALLOWED_DOMAINS = new Set(
  (
    'Accessibility Audits CacheStorage Console CSS Database Debugger DOM DOMDebugger DOMSnapshot ' +
    'Emulation Fetch IO Input Inspector Log Network Overlay Page Performance Profiler Runtime ' +
    'Storage Target WebAudio WebAuthn'
  ).split(' ')
)

// The rest of Target reaches other tabs and profiles.
const ALLOWED_TARGET_METHODS = new Set(['Target.setAutoAttach', 'Target.detachFromTarget'])

const REFUSED_METHODS = new Set([
  // Local files: Orca's extensions run without file access.
  'DOM.setFileInputFiles',
  'Page.handleFileChooser',
  'Page.setDownloadBehavior',
  // Tabs close through tabs.remove, which keeps Orca's pinned-tab guard.
  'Page.close',
  'Page.crash',
  // MHTML snapshots serialize full frame trees without per-subframe extension filtering.
  'Page.captureSnapshot',
  // Legacy DevTools touch-from-mouse synthesis bypasses touch/pointer held-input teardown; real touch uses Input.dispatchTouchEvent.
  'Input.emulateTouchFromMouseEvent',
  // Resizes the underlying WebContents view permanently outside CDP session state.
  'Emulation.setVisibleSize',
  // Chromium restricts profile-wide cookie, tracking and storage methods to trusted CDP clients.
  'Network.getAllCookies',
  'Storage.getCookies',
  'Storage.setCookies',
  'Storage.clearCookies',
  'Storage.getTrustTokens',
  'Storage.clearTrustTokens',
  'Storage.runBounceTrackingMitigations',
  'Storage.sendPendingAttributionReports',
  'Storage.setAttributionReportingLocalTestingMode',
  'Storage.setAttributionReportingTracking',
  'Storage.setInterestGroupTracking',
  'Storage.setInterestGroupAuctionTracking',
  'Storage.setSharedStorageTracking',
  'Storage.getRelatedWebsiteSets',
  'Storage.getAffectedUrlsForThirdPartyCookieMetadata',
  'Storage.setProtectedAudienceKAnonymity'
])

// Native copy/cut/paste commands touch the desktop OS clipboard without clipboard permissions.
const SAFE_KEY_EDIT_COMMANDS = new Set(['selectAll', 'delete', 'undo', 'redo'])

export type DebuggerCommandAccess = {
  extensionId: string
  /** Current URL of the attached tab or child target. */
  targetUrl?: string
  /** Effective host patterns granted to the extension in this session. */
  hostPatterns?: readonly string[]
  /** Whether the extension holds the independent `cookies` manifest or runtime permission. */
  hasCookiesPermission?: boolean
}

export type DebuggerCommandScreen =
  | { refusal: string }
  | { refusal: null; params: Record<string, unknown> }

/** Whether a debugger may look at a document with this URL. */
export function isDebuggableUrl(extensionId: string, url: string): boolean {
  if (isChromeWebStoreUrl(url)) {
    return false
  }
  const parsed = URL.parse(url.startsWith('blob:') ? url.slice('blob:'.length) : url)
  if (!parsed) {
    return url === ''
  }
  if (parsed.protocol === 'chrome-extension:') {
    return parseChromeExtensionUrl(parsed.href)?.extensionId === extensionId
  }
  return ['http:', 'https:', 'about:', 'data:'].includes(parsed.protocol)
}

export function screenDebuggerCommand(
  access: string | DebuggerCommandAccess,
  method: string,
  params: Record<string, unknown>
): DebuggerCommandScreen {
  const context: DebuggerCommandAccess =
    typeof access === 'string' ? { extensionId: access } : access
  const { extensionId } = context
  const [domain = ''] = method.split('.')
  const refused = { refusal: `'${method}' is not allowed` }
  if (
    !ALLOWED_DOMAINS.has(domain) ||
    REFUSED_METHODS.has(method) ||
    (domain === 'Target' && !ALLOWED_TARGET_METHODS.has(method)) ||
    'browserContextId' in params
  ) {
    return refused
  }
  const data = params.data
  if (method === 'Input.dispatchDragEvent' && data && typeof data === 'object' && 'files' in data) {
    return refused
  }
  if (
    method === 'Input.dispatchKeyEvent' &&
    'commands' in params &&
    params.commands !== undefined &&
    (!Array.isArray(params.commands) ||
      !params.commands.every(
        (command) => typeof command === 'string' && SAFE_KEY_EDIT_COMMANDS.has(command)
      ))
  ) {
    return {
      refusal: "'Input.dispatchKeyEvent' clipboard or unsupported edit commands are not allowed"
    }
  }
  if (method === 'Page.navigate' || method === 'Network.loadNetworkResource') {
    const url = typeof params.url === 'string' ? params.url : ''
    if (!URL.parse(url) || !isDebuggableUrl(extensionId, url)) {
      return {
        refusal: method === 'Page.navigate' ? 'Cannot navigate to this URL' : 'Cannot load this URL'
      }
    }
  }
  let nextParams = params
  if (
    method === 'Network.getCookies' ||
    method === 'Network.setCookie' ||
    method === 'Network.setCookies' ||
    method === 'Network.deleteCookies'
  ) {
    const cookieScreen = screenCookieCommand(context, method, params)
    if (cookieScreen.refusal !== null) {
      return cookieScreen
    }
    nextParams = cookieScreen.params
  } else if (domain === 'Storage' || domain === 'CacheStorage') {
    const storageRefusal = screenStorageParameters(context, method, params)
    if (storageRefusal !== null) {
      return { refusal: storageRefusal }
    }
  }
  const screened = screenAgentCdpCommand(method, nextParams)
  return screened.refusal === null
    ? { refusal: null, params: screened.params ?? {} }
    : { refusal: screened.refusal }
}

export {
  filterAuthorizedDebuggerCookies,
  isAuthorizedDebuggerCookieUrl,
  isAuthorizedDebuggerSiteUrl
}
