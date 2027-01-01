// The in-app browser graph that startup reaches only through browser-hub-loader.ts.
import type { WebContents } from 'electron'
import {
  ensureBrowserClientPageRendererAttached,
  installBrowserClientPageRendererLifecycle
} from '../client-pages/renderer/browser-client-page-renderer-runtime'
import { buildBrowserExtensionPageContextMenu } from '../extensions/context-menus/browser-extension-context-menu-host'
import { browserManager } from '../guest-lifecycle/manager/browser-manager'

browserManager.setExtensionMenuBuilder(buildBrowserExtensionPageContextMenu)

export {
  browserCertificateTrustController,
  browserManager
} from '../guest-lifecycle/manager/browser-manager'
export { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'
export { reverifyLocalBrowserWebRtcPolicies } from '../network/egress/local-browser-webrtc-policy'
export { OffscreenBrowserBackend } from '../backends/offscreen-browser-backend'
export { memorySaverIdleMs } from '../backends/offscreen-page-idle-freeing'
export {
  browserSessionsInitialized,
  initializeBrowserSessionsForApp,
  whenBrowserSessionsReadyForRestoredTabs,
  whenBrowserSessionsReadyForRestoredTabsFromHints
} from '../sessions/browser-session-startup'
export { whenBrowserRoutePartitionsReady } from '../routing/partitions/browser-route-partition-retirement-gate'
export { activeBrowserRoutePartitionOrcaProfileId } from '../routing/partitions/browser-route-partition-binding-runtime'
export {
  bindWslHostBrowserRoutePartition,
  wslHostBrowserRouteStorage
} from '../routing/local-host-partitions/wsl-host-browser-route-partition'
export { browserSiteDisplayController } from '../site-settings/display/browser-site-display-controller'
export { handleBrowserGuestLogin } from '../guest-lifecycle/prompts/browser-http-auth-prompt'
export { readBrowserTabLiveRowFields } from '../guest-lifecycle/manager/browser-tab-live-row-fields'
export { configureBrowserClientPageAutomationRuntime } from '../client-pages/execution/browser-client-page-automation-runtime'
export { canFreeBrowserClientPageGuest } from '../client-pages/lifecycle/browser-client-page-memory-registry'
export { localBrowserProfileIdForSession } from '../sessions/profiles/browser-session-local-profile'
export { localSshBrowserTargetIdForSession } from '../routing/local-host-partitions/local-ssh-browser-partitions'
export { getBrowserPageIdleDiscard } from '../guest-lifecycle/browser-page-idle-discard'
export { canReserveBrowserPageDiscard } from '../guest-lifecycle/browser-page-memory'
export { readBrowserGuestDiscardAdmission } from '../guest-lifecycle/manager/registration/browser-guest-discard-protection'
export { installBrowserWebviewHostPolicy } from '../../window/security/browser-webview-host-policy'
export { registerBrowserHandlers, setAgentBrowserBridgeRef } from '../../ipc/browser/browser'

/** A window may already have loaded when the hub does; attach it now instead of at its next load. */
export function installRendererBrowserClientPages(
  renderer: WebContents,
  options: { primary: boolean }
): void {
  installBrowserClientPageRendererLifecycle(renderer, options)
  if (renderer.getURL() !== '' && !renderer.isLoadingMainFrame()) {
    ensureBrowserClientPageRendererAttached(renderer)
  }
}
