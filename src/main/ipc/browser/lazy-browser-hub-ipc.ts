import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { BROWSER_PASSKEY_REQUEST_LIST_CHANNEL } from '#shared/browser/prompts/browser-passkey-request'
import { BROWSER_SIGN_IN_IMPORT_OFFER_LIST_CHANNEL } from '#shared/browser/cookies/browser-sign-in-import-offer'
import type { IpcHandleListener, IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  clientRouteCookieImportSources,
  sshCookieImportRoute
} from '../../browser/cookies/client-route/client-route-cookie-import-source-store'
import {
  browserSessionProfilesBeforeHubLoad,
  getLoadedBrowserHub,
  isBrowserHubLoading,
  loadBrowserHub,
  whenBrowserHubLoaded,
  type BrowserHub
} from '../../browser/hub/browser-hub-loader'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

// The invoke channels registerBrowserHandlers registers; the hub reports drift when it loads.
export const BROWSER_HUB_IPC_CHANNELS = [
  'browser:registerGuest',
  'browser:getGuestMetadata',
  'browser:prepareSshWorkspacePartition',
  'browser:repairGuestRegistration',
  'browser:isGuestRegistered',
  'browser:unregisterGuest',
  'browser:respondWebAuthnAccount',
  'browser:cancelPasskeyRequest',
  'browser:listPasskeyRequests',
  'browser:respondPagePrompt',
  'browser:openStreamedExternalAppLink',
  'browser:proceedCertificate',
  'browser:activeTabChanged',
  'browser:getPageSiteDisplay',
  'browser:zoomPage',
  'browser:setPageSiteColorScheme',
  'browser:setPageSiteFitWidth',
  'browser:setPageAudioMuted',
  'browser:openDevTools',
  'browser:closeDevTools',
  'browser:setDevToolsDockBounds',
  'browser:replaceFrameMisspelling',
  'browser:addWordToDictionary',
  'browser:copyImageAt',
  'browser:setViewportOverride',
  'browser:setAnnotationViewportBridge',
  'browser:cancelDownload',
  'browser:preparePageAttach',
  'browser:waitForPageRestore',
  'browser:reserveGuestDiscard',
  'browser:acknowledgeGuestRemoval',
  'browser:wakeClientPage',
  'browser:getGuestDiscardProtection',
  'browser:insertDictationText',
  'browser:setGrabMode',
  'browser:captureCleanPage',
  'browser:awaitGrabSelection',
  'browser:setGrabLabelAvoidArea',
  'browser:grabPickedElementPresent',
  'browser:cancelGrab',
  'browser:captureSelectionScreenshot',
  'browser:extractHoverPayload',
  'browser:navigateGrabSelection',
  'browser:session:listProfiles',
  'browser:session:getDefaultProfile',
  'browser:session:createProfile',
  'browser:session:ensureManagedProfile',
  'browser:identity:get',
  'browser:identity:set',
  'browser:session:deleteProfile',
  'browser:session:setDefaultProfile',
  'browser:session:importCookies',
  'browser:session:resolvePartition',
  'browser:sitePermissions:list',
  'browser:sitePermissions:set',
  'browser:session:googleCookieClearTarget',
  'browser:session:clearGoogleCookies',
  'browser:session:importFromBrowserForClientHost',
  'browser:session:importCookiesForClientHost',
  'browser:session:clearCookies',
  'browser:session:clearCookiesForClientHost',
  'browser:session:clearCookiesForSshHost',
  'browser:session:detectBrowsers',
  'browser:session:detectBrowsersForClientHost',
  'browser:session:importFromBrowser',
  'browser:session:listSourceSites',
  'browser:session:cookieRefreshSource',
  'browser:session:refreshCookies',
  'browser:session:chooseImportFolder',
  'browser:session:previewImportFolder',
  'browser:session:previewImportBrowser',
  'browser:session:canOfferPasswordFile',
  'browser:session:chooseImportFile',
  'browser:session:releaseImportSource',
  'browser:session:stopImport',
  'browser:session:importDataFromBrowser',
  'browserExtensions:list',
  'browserExtensions:setEnabled',
  'browserExtensions:remove',
  'browserExtensions:loadUnpacked',
  'browserExtensions:reload',
  'browserExtensions:openOptions',
  'browserExtensions:reviewUpdate',
  'browserExtensions:toolbarState',
  'browserExtensions:setPinned',
  'browserExtensions:activateAction',
  'browserExtensions:pageIcon',
  'browserExtensions:sidePanels',
  'browserExtensions:sidePanelAttach',
  'browserExtensions:sidePanelClose',
  'browserExtensions:sidePanelShown',
  'browserExtensions:installFromWebStore',
  'browserExtensions:respondInstallPrompt',
  'browserExtensions:contextMenuClick',
  'browserExtensions:actionContextMenu',
  'browserPasswords:getStatus',
  'browserPasswords:list',
  'browserPasswords:respondSavePrompt',
  'browserPasswords:fill',
  'browserPasswords:getEntryDetails',
  'browserPasswords:copyPassword',
  'browserPasswords:addEntry',
  'browserPasswords:updateEntry',
  'browserPasswords:deleteEntry',
  'browserPasswords:deleteAll',
  'browserPasswords:listNever',
  'browserPasswords:removeNever',
  'browserPasswords:importCsv',
  'browserPasswords:importFromBrowser',
  'browserPasswords:setAgentAccess',
  'browserPasswords:listAgentAudit',
  'browser:listSignInImportOffers',
  'browser:respondSignInImportOffer'
] as const

// Idle renderers ask these on every launch; before the hub loads there are no pages, prompts or saved profiles.
const ANSWERS_BEFORE_HUB_LOAD = new Map<string, (event: IpcMainInvokeEvent) => unknown>([
  [BROWSER_PASSKEY_REQUEST_LIST_CHANNEL, () => []],
  [BROWSER_SIGN_IN_IMPORT_OFFER_LIST_CHANNEL, () => []],
  [
    'browser:session:listProfiles',
    (event) => (isTrustedBrowserRenderer(event.sender) ? browserSessionProfilesBeforeHubLoad() : [])
  ],
  ['browser:session:getDefaultProfile', () => null]
])

// Electron keeps the same shims throughout. Publish only a complete table, so failures can retry.
export function registerLazyBrowserHubHandlers(
  register: (hub: BrowserHub, registrar: IpcHandleRegistrar) => void
): void {
  let published: Map<string, IpcHandleListener> | undefined
  function handlersFor(hub: BrowserHub): Map<string, IpcHandleListener> {
    if (published) {
      return published
    }
    const handlers = new Map<string, IpcHandleListener>()
    register(hub, {
      handle(channel, listener) {
        if (handlers.has(channel)) {
          throw new Error(`Duplicate browser IPC handler for ${channel}`)
        }
        handlers.set(channel, listener)
      }
    })
    const listed = new Set<string>(BROWSER_HUB_IPC_CHANNELS)
    const drift = [
      ...[...handlers.keys()].filter((channel) => !listed.has(channel)),
      ...[...listed].filter((channel) => !handlers.has(channel))
    ]
    if (drift.length > 0) {
      throw new Error(`BROWSER_HUB_IPC_CHANNELS is out of date: ${drift.join(', ')}`)
    }
    published = handlers
    return handlers
  }

  // A remote default host needs this desktop's import badges even without any browser tabs.
  ipcMain.removeHandler('browser:session:clientRouteImportSources')
  ipcMain.handle(
    'browser:session:clientRouteImportSources',
    (event, args: { environmentId?: unknown; sshTargetId?: unknown }) => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return {}
      }
      if (typeof args?.environmentId === 'string') {
        return clientRouteCookieImportSources(args.environmentId)
      }
      return typeof args?.sshTargetId === 'string'
        ? clientRouteCookieImportSources(sshCookieImportRoute(args.sshTargetId))
        : {}
    }
  )

  for (const channel of BROWSER_HUB_IPC_CHANNELS) {
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, async (event, ...args) => {
      const answer = ANSWERS_BEFORE_HUB_LOAD.get(channel)
      if (answer && !getLoadedBrowserHub() && !isBrowserHubLoading()) {
        return answer(event)
      }
      const handlers = published ?? handlersFor(await loadBrowserHub())
      return handlers.get(channel)!(event, ...args)
    })
  }
  // Runtime commands also need the settings subscriptions before the first renderer invoke.
  whenBrowserHubLoaded((hub) => {
    try {
      handlersFor(hub)
    } catch (error) {
      console.error('[browser-hub] Browser IPC registration failed:', error)
    }
  })
}
