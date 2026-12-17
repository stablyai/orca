/** Main's on-demand move registration without pulling startup recovery modules. */
import { BrowserWindow } from 'electron'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { activeBrowserRoutePartitionOrcaProfileId } from '../../../browser/routing/partitions/browser-route-partition-binding-runtime'
import {
  bindWslHostBrowserRoutePartition,
  wslHostBrowserRouteStorage
} from '../../../browser/routing/local-host-partitions/wsl-host-browser-route-partition'
import type { WslMoveBrowserCookieCopyDependencies } from '../desktop-state/wsl-move-browser-cookie-copy'
import type { Store } from '../../loading-store/store'
import { ensureWslMoveStartupRegistered } from './wsl-move-registration'
import { getLoadedBrowserHub, loadBrowserHub } from '../../../browser/hub/browser-hub-loader'

export function productionWslMoveBrowserCookieCopyDependencies(
  userDataPath: string
): WslMoveBrowserCookieCopyDependencies {
  return {
    userDataPath,
    // Why a window: win32 quits on window-all-closed, which the copy's hidden windows would trigger.
    sessionsReady: () =>
      getLoadedBrowserHub()?.browserSessionsInitialized() === true &&
      BrowserWindow.getAllWindows().some((window) => !window.isDestroyed()),
    orcaProfileId: activeBrowserRoutePartitionOrcaProfileId,
    listEnvironments: async () => await listEnvironments(userDataPath),
    listBrowserProfiles: () => getLoadedBrowserHub()?.browserSessionRegistry.listProfiles() ?? [],
    resolveHostStorage: wslHostBrowserRouteStorage,
    bindHostPartition: bindWslHostBrowserRoutePartition,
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

export function ensureWslMoveStartupRegisteredInMain(userDataPath: string, store: Store): void {
  // The cookie copy needs initialized browser sessions; its next pass retries once they are.
  void loadBrowserHub().catch((error: unknown) => {
    console.warn('[wsl-move] Could not load the browser for the login copy:', error)
  })
  ensureWslMoveStartupRegistered(
    userDataPath,
    store,
    productionWslMoveBrowserCookieCopyDependencies(userDataPath)
  )
}
