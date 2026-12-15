/** Main's move startup: the `browser-cookies` store runs on main's own browser sessions. */
import { BrowserWindow } from 'electron'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { activeBrowserRoutePartitionOrcaProfileId } from '../../../browser/routing/partitions/browser-route-partition-binding-runtime'
import { browserSessionRegistry } from '../../../browser/sessions/profiles/browser-session-registry'
import { browserSessionsInitialized } from '../../../browser/sessions/browser-session-startup'
import {
  bindWslHostBrowserRoutePartition,
  wslHostBrowserRouteStorage
} from '../../../browser/routing/local-host-partitions/wsl-host-browser-route-partition'
import type { WslMoveBrowserCookieCopyDependencies } from '../desktop-state/wsl-move-browser-cookie-copy'
import type { Store } from '../../loading-store/store'
import { ensureWslMoveStartupRegistered, startWslMoveStartup } from './wsl-move-startup'

function productionWslMoveBrowserCookieCopyDependencies(
  userDataPath: string
): WslMoveBrowserCookieCopyDependencies {
  return {
    userDataPath,
    // Why a window: win32 quits on window-all-closed, which the copy's hidden windows would trigger.
    sessionsReady: () =>
      browserSessionsInitialized() &&
      BrowserWindow.getAllWindows().some((window) => !window.isDestroyed()),
    orcaProfileId: activeBrowserRoutePartitionOrcaProfileId,
    listEnvironments: async () => await listEnvironments(userDataPath),
    listBrowserProfiles: () => browserSessionRegistry.listProfiles(),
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
  ensureWslMoveStartupRegistered(
    userDataPath,
    store,
    productionWslMoveBrowserCookieCopyDependencies(userDataPath)
  )
}

export function startWslMoveStartupInMain(userDataPath: string, store: Store): Promise<void> {
  return startWslMoveStartup(
    userDataPath,
    store,
    productionWslMoveBrowserCookieCopyDependencies(userDataPath)
  )
}
