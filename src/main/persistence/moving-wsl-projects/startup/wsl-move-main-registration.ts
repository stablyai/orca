/** Main's on-demand move registration without pulling startup recovery modules. */
import { BrowserWindow } from 'electron'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'
import type { WslMoveBrowserCookieCopyDependencies } from '../desktop-state/wsl-move-browser-cookie-copy'
import type { Store } from '../../loading-store/store'
import { ensureWslMoveStartupRegistered } from './wsl-move-registration'
import {
  getLoadedBrowserHub,
  loadBrowserHub,
  type BrowserHub
} from '../../../browser/hub/browser-hub-loader'

export function productionWslMoveBrowserCookieCopyDependencies(
  userDataPath: string
): WslMoveBrowserCookieCopyDependencies {
  function sessions(): BrowserHub {
    const hub = getLoadedBrowserHub()
    if (!hub) {
      throw new Error('wsl_move_browser_sessions_not_ready')
    }
    return hub
  }
  return {
    userDataPath,
    // Only an actual cookie rewrite needs sessions, including when recovery registered the store first.
    sessionsReady: async () => {
      const hub = await loadBrowserHub()
      // Destroying the copy's hidden windows must not close the last window on Windows.
      const hasWindow = () => BrowserWindow.getAllWindows().some((window) => !window.isDestroyed())
      if (!hub.browserSessionsInitialized() || !hasWindow()) {
        return false
      }
      await hub.whenBrowserRoutePartitionsReady()
      return hasWindow()
    },
    orcaProfileId: async () => (await loadBrowserHub()).activeBrowserRoutePartitionOrcaProfileId(),
    listEnvironments: async () => await listEnvironments(userDataPath),
    listBrowserProfiles: () => sessions().browserSessionRegistry.listProfiles(),
    resolveHostStorage: (...args) => sessions().wslHostBrowserRouteStorage(...args),
    bindHostPartition: (...args) => sessions().bindWslHostBrowserRoutePartition(...args),
    copyCookies: async (...args) =>
      (
        await import('../../../browser/cookies/browser-partition-cookie-copy')
      ).copyBrowserPartitionCookies(...args),
    flushCookies: async (...args) =>
      (
        await import('../../../browser/cookies/browser-partition-cookie-copy')
      ).flushBrowserPartitionCookies(...args)
  }
}

export function ensureWslMoveStartupRegisteredInMain(
  userDataPath: string,
  store: Store
): WslMoveBrowserCookieCopyDependencies {
  const browser = productionWslMoveBrowserCookieCopyDependencies(userDataPath)
  ensureWslMoveStartupRegistered(userDataPath, store, browser)
  return browser
}
