import {
  admitBrowserPageAttach,
  isBrowserPageAttachMarker,
  associateBrowserPageAttach,
  closeBrowserMemoryRenderer,
  startBrowserPageAttach
} from '../../browser/guest-lifecycle/browser-page-memory'
import { app, session, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import { resolveMainBundleDir } from '../../worker-threads/worker-thread-entry-path'
<<<<<<< HEAD
import { TOPO_BROWSER_GUEST_WEB_PREFERENCES } from '../../../shared/browser/guest-lifecycle/browser-guest-web-preferences'
=======
import {
  DNS_PREFETCH_DISABLED_ARGUMENT,
  ORCA_BROWSER_GUEST_WEB_PREFERENCES
} from '../../../shared/browser/guest-lifecycle/browser-guest-web-preferences'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
import { BROWSER_TAB_SCROLLBARS_ARGUMENT } from '../../../shared/browser/guest-lifecycle/browser-guest-native-theme'
import { normalizeBrowserNavigationUrl } from '../../../shared/browser/navigation/browser-url'
import { browserManager } from '../../browser/guest-lifecycle/manager/browser-manager'
import { browserSessionRegistry } from '../../browser/sessions/profiles/browser-session-registry'
import {
  enforceLocalSshWebRtcPolicyForGuest,
  isLocalSshBrowserPartition
} from '../../browser/routing/local-host-partitions/local-ssh-browser-partitions'
import {
  ensureLocalBrowserWebRtcGuard,
  syncLocalBrowserWebRtcPolicyForGuest
} from '../../browser/network/egress/local-browser-webrtc-policy'
import {
  browserRouteSessionRegistry,
  browserRouteWebContentsRegistry
} from '../../browser/routing/sessions/browser-route-session-runtime'
import '../../../shared/topo-profiles/constants'
import { TOPO_BROWSER_BLANK_URL } from '../../../shared/browser/browser-blank-page'
import {
  DOC_PREVIEW_PARTITION,
  parseDocPreviewUrl
} from '../../../shared/document-preview/doc-preview-scheme'
import { setDocPreviewFailureSink } from '../../browser/document-preview/doc-preview-failure-notice'
import {
  getDocPreviewGrant,
  revokeAllDocPreviewGrants
} from '../../browser/document-preview/doc-preview-grant-registry'
import { isDocPreviewSession } from '../../browser/document-preview/doc-preview-protocol'
import { registerHostFrameNavigationGuard } from './host-frame-navigation-guard'
import { installPrivilegedWindowNavigationPolicy } from './privileged-window-navigation'
import { parseChromeExtensionUrl } from '../../../shared/browser/extensions/browser-extension-url'
import { isBrowserExtensionSupportEnabled } from '../../browser/extensions/browser-extension-support'
import {
  admitBrowserExtensionSidePanelAttachIfLoaded,
  associateBrowserExtensionSidePanelGuestIfLoaded,
  getBrowserExtensionSessionForProfileIfLoaded,
  holdWebviewFirstLoadForExtensionsIfLoaded,
  isBrowserExtensionEnabledInProfileIfLoaded,
  isBrowserExtensionSidePanelAttachMarkerIfLoaded,
  linkBrowserExtensionsToRouteSessionIfLoaded,
  startBrowserExtensionSidePanelGuestIfLoaded
} from '../../browser/extensions/browser-extension-runtime-hooks'
import { installBrowserJavaScriptDialogs } from '../../browser/guest-lifecycle/prompts/browser-javascript-dialogs'
import { trackBrowserGuestNativeTheme } from '../../browser/guest-lifecycle/browser-guest-native-theme'
import { installNativeChatVisualGuestTheme } from '../../host/native-chat-visual-guest-theme'
import {
  admitPluginFrameAttach,
  attachPluginFrameGuest,
  isPluginFramePartition
} from '../../plugins/panels/guest-isolation/plugin-frame-guest-registry'
import { WEB_CONTENTS_MAX_LISTENERS_PER_EVENT } from '../web-contents-listener-budget'
import { isAdmissibleClaudeAiAttach } from '../claude-ai-webview-admission'

/** topo-preview is outside normal browser URL admission; require the doc partition and a main-minted user-preview grant. */
function isAdmissibleDocPreviewAttach(partition: string, src: string): boolean {
  if (partition !== DOC_PREVIEW_PARTITION) {
    return false
  }
  const target = parseDocPreviewUrl(src)
  return target !== null && getDocPreviewGrant(target.grantId) !== null
}

/**
 * Why its own rule: extension pages (options, tabs.create) are not typed URLs, so they attach only
 * in a partition whose extension profile has that extension installed and enabled: a local
 * profile's, or an SSH page's. This-device and doc-preview partitions never qualify.
 */
function isAdmissibleExtensionPageAttach(profileId: string | null, src: string): boolean {
  const extensionUrl = parseChromeExtensionUrl(src)
  if (!extensionUrl || !profileId || !isBrowserExtensionSupportEnabled()) {
    return false
  }
  // Loaded covers one Settings is still turning on; enabled covers one its profile has yet to load.
  return Boolean(
    getBrowserExtensionSessionForProfileIfLoaded(profileId)?.extensions.getExtension(
      extensionUrl.extensionId
    ) || isBrowserExtensionEnabledInProfileIfLoaded(profileId, extensionUrl.extensionId)
  )
}

export function installMainWindowWebviewSecurity(mainWindow: BrowserWindow): void {
  installNativeChatVisualGuestTheme(mainWindow)
  installPrivilegedWindowNavigationPolicy(mainWindow.webContents)
  // Why: plugin panels are frames of this renderer; same IP-handling fence as doc preview guests.
  mainWindow.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  ensureLocalBrowserWebRtcGuard()
  // Why here and on every fresh shell document: the renderer holds the only record of which
  // preview owns which grant, and a reload throws that record away. Grants it can no longer
  // release would stay live read authorities for the rest of the process.
  revokeAllDocPreviewGrants()
  mainWindow.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      revokeAllDocPreviewGrants()
    }
  })
  // These WebContents own every preview and its failure sink; destruction leaves no readers.
  const mainWebContentsId = mainWindow.webContents.id
  const associateCreatedGuest = (_event: Electron.Event, guest: Electron.WebContents): void => {
    // Each browser subsystem watches a page's lifetime, so a restore alone passes Node's default 10.
    if (guest.getType() === 'webview') {
      guest.setMaxListeners(WEB_CONTENTS_MAX_LISTENERS_PER_EVENT)
    }
    associateBrowserPageAttach(guest)
    associateBrowserExtensionSidePanelGuestIfLoaded(guest)
  }
  app.on('web-contents-created', associateCreatedGuest)
  mainWindow.webContents.on('destroyed', () => {
    app.off('web-contents-created', associateCreatedGuest)
    closeBrowserMemoryRenderer(mainWebContentsId)
    setDocPreviewFailureSink(null)
    revokeAllDocPreviewGrants()
  })
  // Install containment before any plugin/chat srcdoc frame is created.
  registerHostFrameNavigationGuard(mainWindow.webContents)

  const mainBundleDir = resolveMainBundleDir(__dirname)
  const browserGuestPreload = join(mainBundleDir, 'browser-guest-preload.js')
  // Only previews get this pinned editor-link preload; never accept renderer preload values or expose it to browsing guests.
  const docPreviewLinkPreload = join(mainBundleDir, 'doc-preview-link-preload.js')
  const pluginFrameGuestPreload = join(mainBundleDir, 'plugin-frame-guest-preload.js')
  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    const src = typeof params.src === 'string' ? params.src : ''
    let attachArgument: string | null = null
    const normalizedSrc = normalizeBrowserNavigationUrl(src)
    const partition = typeof webPreferences.partition === 'string' ? webPreferences.partition : ''
    // Plugin partitions are their own rule: never a browser guest, never another plugin's origin.
    if (isPluginFramePartition(partition)) {
      if (!admitPluginFrameAttach(partition, src)) {
        event.preventDefault()
        return
      }
      hardenPluginFrameGuestPreferences(webPreferences, pluginFrameGuestPreload, partition)
      delete params.preload
      delete params.allowpopups
      return
    }
    const profileId = browserSessionRegistry.profileIdForPartition(partition)
    const isProfilePartition = profileId !== null
    const isRoutePartition = browserRouteSessionRegistry.isAllowedPartition(partition)
    // Direct-SSH partitions exist only after proxy verification; renderer URLs need no main-side grants, like profile partitions.
    const isLocalSshPartition = isLocalSshBrowserPartition(partition)
    if (isBrowserPageAttachMarker(src)) {
      try {
        attachArgument = admitBrowserPageAttach(src, mainWindow.webContents.id, partition)
      } catch {
        event.preventDefault()
        return
      }
    }
    const isDocPreviewAttach = isAdmissibleDocPreviewAttach(partition, src)
    // The Claude artifact panel keeps claude.ai's session in its own persistent partition.
    const isClaudeAiAttach = isAdmissibleClaudeAiAttach(partition, src)
    // SSH and This-device pages run their local profile's extensions in their own session.
    const extensionProfileId =
      profileId ??
      (isRoutePartition || isLocalSshPartition
        ? linkBrowserExtensionsToRouteSessionIfLoaded(session.fromPartition(partition))
        : null)
    const isExtensionPageAttach = isAdmissibleExtensionPageAttach(
      isRoutePartition ? null : extensionProfileId,
      src
    )
    // Why a main-minted marker: main must know a panel guest before it loads, and picks its page.
    let isSidePanelAttach = false
    if (isBrowserExtensionSidePanelAttachMarkerIfLoaded(src)) {
      if (
        !extensionProfileId ||
        !isBrowserExtensionSupportEnabled() ||
        !admitBrowserExtensionSidePanelAttachIfLoaded(src, mainWindow.webContents.id, partition)
      ) {
        event.preventDefault()
        return
      }
      isSidePanelAttach = true
    }

    // Require an allowlisted src/partition; renderer mistakes must not grant preload/Node authority.
    if (
      !isDocPreviewAttach &&
      !isExtensionPageAttach &&
      !isSidePanelAttach &&
      !isClaudeAiAttach &&
      ((!normalizedSrc && !attachArgument) ||
        (!isProfilePartition && !isRoutePartition && !isLocalSshPartition) ||
        (isRoutePartition && normalizedSrc !== TOPO_BROWSER_BLANK_URL && !attachArgument))
    ) {
      event.preventDefault()
      return
    }

    delete params.preload
    // Install main-world close policy before inline scripts can call window.close.
    webPreferences.preload = isDocPreviewAttach ? docPreviewLinkPreload : browserGuestPreload
    // Clear legacy preloadURL as well as preload so guests cannot inherit the main bridge.
    delete (webPreferences as Record<string, unknown>).preloadURL
    // Electron 43 omits inherited arguments; clear defensively so future inheritance cannot leak browser-host identity.
    delete webPreferences.additionalArguments
    if (attachArgument || isSidePanelAttach) {
      delete params.src
    }
    webPreferences.nodeIntegration = false
    // Iframes need the passkey watch and framed extension pages; sandboxed, it only runs the preloads per frame.
    webPreferences.nodeIntegrationInSubFrames = !isDocPreviewAttach
    webPreferences.enableBlinkFeatures = ''
    webPreferences.disableBlinkFeatures = ''
    webPreferences.webSecurity = true
    webPreferences.allowRunningInsecureContent = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    // Force hardened guest preferences even if host markup omits/misspells them.
<<<<<<< HEAD
    Object.assign(webPreferences, TOPO_BROWSER_GUEST_WEB_PREFERENCES)
    if (!isDocPreviewAttach && !isSidePanelAttach) {
=======
    Object.assign(webPreferences, ORCA_BROWSER_GUEST_WEB_PREFERENCES)
    if (isDocPreviewAttach) {
      webPreferences.additionalArguments = [DNS_PREFETCH_DISABLED_ARGUMENT]
    } else if (!isSidePanelAttach) {
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
      webPreferences.additionalArguments = [BROWSER_TAB_SCROLLBARS_ARGUMENT]
    }
    // Preserve only the registry-validated partition so isolated profiles keep their storage.
    webPreferences.partition = partition
    // A profile starts its extensions with its first tab, not at launch.
    if (extensionProfileId) {
      browserSessionRegistry.attachExtensions(extensionProfileId)
      holdWebviewFirstLoadForExtensionsIfLoaded(mainWindow.webContents, extensionProfileId, params)
    }
  })

  mainWindow.webContents.on('did-attach-webview', (_event, guest) => {
    if (attachPluginFrameGuest(guest, mainWindow.webContents)) {
      return
    }
    // Side panels keep the action popup's own link and navigation policy, not a tab's.
    if (startBrowserExtensionSidePanelGuestIfLoaded(guest)) {
      return
    }
    if (isDocPreviewSession(guest.session)) {
      // workspace-doc guests cannot use browser routing/popups/auth identity; attach this live host as their read-failure sink.
      setDocPreviewFailureSink(mainWindow.webContents)
      browserManager.attachGuestPolicies(guest, null, {
        profile: 'workspace-doc',
        host: mainWindow.webContents
      })
      return
    }
    // Install popup/navigation policy at creation or early redirects/target=_blank can outrun registration.
    browserManager.attachGuestPolicies(guest)
    trackBrowserGuestNativeTheme(guest)
    installBrowserJavaScriptDialogs(guest, () => browserManager.resolvePagePromptTarget(guest))
    // Route guests stay blank until exact main-owned registration and override generic popup routing.
    const routeGuest = browserRouteWebContentsRegistry.attachGuest(guest)
    // Proxies cannot block WebRTC UDP; enforce it per WebContents.
    enforceLocalSshWebRtcPolicyForGuest(guest)
    // Chromium copies the host's disable_non_proxied_udp into new webviews; restore default only for direct local profiles.
    if (!routeGuest) {
      syncLocalBrowserWebRtcPolicyForGuest(guest)
    }
    let domReadyFired = false
    const onEarlyDomReady = (): void => {
      domReadyFired = true
    }
    guest.once('dom-ready', onEarlyDomReady)
    void import('../../browser-passwords/browser-password-guest-service')
      .then(({ attachBrowserPasswordGuest }) => {
        if (guest.isDestroyed()) {
          return
        }
        guest.removeListener('dom-ready', onEarlyDomReady)
        attachBrowserPasswordGuest(guest, domReadyFired)
      })
      .catch((error) => {
        guest.removeListener('dom-ready', onEarlyDomReady)
        console.warn('[browser-passwords] Failed to load password guest service:', error)
      })
    void import('../../browser/cookies/sign-in-import/browser-sign-in-import-offers')
      .then(({ attachBrowserSignInImportGuest }) => {
        if (!guest.isDestroyed()) {
          attachBrowserSignInImportGuest(guest)
        }
      })
      .catch((error) => {
        console.warn('[browser-sign-in-import] Failed to load sign-in import offers:', error)
      })
    if (!routeGuest) {
      startBrowserPageAttach(guest)
    }
  })
}

// Derived by Electron from the embedder (zoom follows the host window); everything else is pinned.
const PLUGIN_FRAME_GUEST_INHERITED_PREFERENCES: ReadonlySet<string> = new Set(['zoomFactor'])

/** Renderer markup is a request: main drops every preference it did not pin, then pins its set. */
function hardenPluginFrameGuestPreferences(
  webPreferences: Electron.WebPreferences,
  preload: string,
  partition: string
): void {
  // Allowlist, not denylist: a preference Electron adds later cannot reach a plugin guest unreviewed.
  for (const key of Object.keys(webPreferences)) {
    if (!PLUGIN_FRAME_GUEST_INHERITED_PREFERENCES.has(key)) {
      Reflect.deleteProperty(webPreferences, key)
    }
  }
  // Why not a typed field: Electron derives it from `allowpopups` before this event.
  Object.assign(webPreferences, { disablePopups: true })
  Object.assign(webPreferences, TOPO_BROWSER_GUEST_WEB_PREFERENCES, {
    partition,
    preload,
    additionalArguments: [DNS_PREFETCH_DISABLED_ARGUMENT],
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    nodeIntegrationInWorker: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    javascript: true,
    plugins: false,
    navigateOnDragDrop: false,
    spellcheck: false,
    // Plugins have Topo's own UI for prompts; alert/confirm would block the guest silently.
    disableDialogs: true,
    enableBlinkFeatures: '',
    disableBlinkFeatures: ''
  } satisfies Electron.WebPreferences)
}
