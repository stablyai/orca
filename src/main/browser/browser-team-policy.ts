import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../shared/orca-profiles/orca-cloud-team-policy'
import { isTeamFeatureBlocked } from '../orca-profiles/cloud-auth/active-team-capabilities'
import {
  isAgentRpcCaller,
  type RpcCallerIdentity
} from '../runtime/rpc/callers/rpc-caller-identity'
import { BrowserError } from './browser-error'

// Methods a person's desktop, web, or mobile browser pane uses for manual browsing.
const HUMAN_VIEWER_BROWSER_RPC_METHODS = new Set<string>([
  'browser.back',
  'browser.forward',
  'browser.goto',
  'browser.reload',
  'browser.stop',
  'browser.certificate.proceed',
  'browser.dialogAccept',
  'browser.dialogDismiss',
  'browser.pagePromptAnswer',
  'browser.fileChooserAnswer',
  'browser.keyboardInsertText',
  'browser.keypress',
  'browser.type',
  'browser.mouseClick',
  'browser.mouseDown',
  'browser.mouseMove',
  'browser.mouseUp',
  'browser.mouseWheel',
  'browser.dropFiles',
  'browser.viewport',
  'browser.zoom',
  'browser.siteDisplay',
  'browser.setSiteColorScheme',
  'browser.setSiteFitWidth',
  'browser.setAudioMuted',
  'browser.findInPage',
  'browser.stopFindInPage',
  'browser.replaceMisspelling',
  'browser.addWordToDictionary',
  'browser.saveImage',
  'browser.readImage',
  'browser.tabCreate',
  'browser.tabShow',
  'browser.tabClose',
  'browser.screencast',
  'browser.screencast.ack',
  'browser.screencast.unsubscribe',
  'browser.screencast.reclaimForDesktop',
  'browser.readPrintPdf',
  'browser.releasePrintPdf',
  'browser.downloadCopyStream',
  'browser.releaseDownloadCopy',
  'browser.profileList',
  'browser.profileCreate',
  'browser.profileDelete',
  'browser.profileSetDefault',
  'browser.profileDetectBrowsers',
  'browser.profileImportFromBrowser',
  'browser.profileImportSitesFromBrowser',
  'browser.profileListSourceSites',
  'browser.profileCookieRefreshSource',
  'browser.profileRefreshCookies',
  'browser.profileClearGoogleCookies',
  'browser.profileClearDefaultCookies',
  'browser.profileClearCookies',
  'browser.identity.get',
  'browser.identity.set',
  'browser.grab.setMode',
  'browser.grab.await',
  'browser.grab.cancel',
  'browser.grab.pickedPresent',
  'browser.grab.captureSelection',
  'browser.grab.extractHover',
  'browser.grab.navigate',
  'browser.grab.viewportBridge',
  'browser.grab.watch',
  'browser.clientHost.attach',
  'browser.clientHost.commandResult',
  'browser.clientHost.requestResult',
  'browser.clientHost.pageMetadata',
  'browser.clientHost.fileChannel.begin',
  'browser.clientHost.fileChannel.read',
  'browser.clientHost.fileChannel.write',
  'browser.clientHost.fileChannel.abort',
  'browser.clientPage.initializationAction'
])

let agentBrowserUseEnabledResolver: (() => boolean) | null = null
let agentBrowserPolicyReadyLoader: (() => Promise<unknown> | null) | null = null

export function setAgentBrowserUseEnabledResolver(
  resolver: (() => boolean) | null,
  options?: { ensureReady?: (() => Promise<unknown> | null) | null }
): void {
  agentBrowserUseEnabledResolver = resolver
  agentBrowserPolicyReadyLoader = resolver ? (options?.ensureReady ?? null) : null
}

export function isAgentBrowserUseDisabledBySetting(): boolean {
  return agentBrowserUseEnabledResolver !== null && !agentBrowserUseEnabledResolver()
}

function isHumanViewerBrowserRpc(method: string, caller: RpcCallerIdentity | undefined): boolean {
  return !isAgentRpcCaller(caller) && HUMAN_VIEWER_BROWSER_RPC_METHODS.has(method)
}

/** Retries unknown stored team policy once for an agent need; returns null immediately when already known. */
export function ensureAgentBrowserPolicyReady(): Promise<unknown> | null {
  return agentBrowserPolicyReadyLoader?.() ?? null
}

/** Retries unknown stored team policy for agent browser RPCs without delaying human browsing. */
export function ensureTeamAllowsBrowserRpcReady(
  method: string,
  caller: RpcCallerIdentity | undefined
): Promise<unknown> | null {
  if (!method.startsWith('browser.') || isHumanViewerBrowserRpc(method, caller)) {
    return null
  }
  return ensureAgentBrowserPolicyReady()
}

const AGENT_COOKIE_RPC_METHODS = new Set([
  'browser.cookie.get',
  'browser.cookie.set',
  'browser.cookie.delete'
])

const COOKIE_IMPORT_RPC_METHODS = new Set([
  'browser.profileImportFromBrowser',
  'browser.profileImportSitesFromBrowser',
  'browser.profileListSourceSites',
  'browser.profileCookieRefreshSource',
  'browser.profileRefreshCookies'
])

export function isTeamBrowserUseBlocked(): boolean {
  return isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.browserUse)
}

export function isTeamBrowserCookieImportBlocked(): boolean {
  return isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.browserCookieImport)
}

export function isTeamBrowserPasswordImportBlocked(): boolean {
  return isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.browserPasswordImport)
}

export function isTeamBrowserAgentCookieAccessBlocked(): boolean {
  return isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.browserAgentCookieAccess)
}

export function isTeamBrowserExtensionsBlocked(): boolean {
  return isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.browserExtensions)
}

export function assertTeamAllowsBrowserUse(): void {
  if (isTeamBrowserUseBlocked()) {
    throw new BrowserError('browser_use_disabled', 'Browser Use is turned off by your team.')
  }
  if (isAgentBrowserUseDisabledBySetting()) {
    throw new BrowserError(
      'browser_use_disabled',
      'Agent Browser Use is turned off in Settings > Browser.'
    )
  }
}

export function assertTeamAllowsBrowserRpc(
  method: string,
  caller: RpcCallerIdentity | undefined
): void {
  if (!method.startsWith('browser.')) {
    return
  }
  if (COOKIE_IMPORT_RPC_METHODS.has(method) && isTeamBrowserCookieImportBlocked()) {
    throw new BrowserError(
      'browser_cookie_import_disabled',
      'Cookie import is turned off by your team.'
    )
  }
  if (
    AGENT_COOKIE_RPC_METHODS.has(method) &&
    isAgentRpcCaller(caller) &&
    isTeamBrowserAgentCookieAccessBlocked()
  ) {
    throw new BrowserError(
      'browser_cookie_access_disabled',
      'Agent cookie access is turned off by your team.'
    )
  }
  if (isHumanViewerBrowserRpc(method, caller)) {
    return
  }
  const blockedByTeam = isTeamBrowserUseBlocked()
  const blockedBySetting = !blockedByTeam && isAgentBrowserUseDisabledBySetting()
  if (!blockedByTeam && !blockedBySetting) {
    return
  }
  throw new BrowserError(
    'browser_use_disabled',
    blockedByTeam
      ? 'Browser Use is turned off by your team.'
      : 'Agent Browser Use is turned off in Settings > Browser.'
  )
}
