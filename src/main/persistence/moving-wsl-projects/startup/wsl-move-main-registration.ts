/** Main's on-demand move registration without pulling startup recovery modules. */
import {
  clientCookieTargetKey,
  clientHostCookieTargetKey,
  wasCookiePartitionClearedSince,
  readCookieTargetEpoch,
  snapshotCookieImportPartitionGenerations
} from '../../../browser/cookies/refresh/browser-cookie-import-record'
import { BrowserWindow } from 'electron'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { activeBrowserRoutePartitionOrcaProfileId } from '../../../browser/routing/partitions/browser-route-partition-binding-runtime'
import { browserSessionRegistry } from '../../../browser/sessions/profiles/browser-session-registry'
import { browserSessionsInitialized } from '../../../browser/sessions/browser-session-startup'
import {
  reserveWslHostBrowserRoutePartitions,
  wslHostBrowserRouteStorage
} from '../../../browser/routing/local-host-partitions/wsl-host-browser-route-partition'
import type { WslMoveBrowserCookieCopyDependencies } from '../desktop-state/wsl-move-browser-cookie-copy'
import type { Store } from '../../loading-store/store'
import { ensureWslMoveStartupRegistered } from './wsl-move-registration'

export function productionWslMoveBrowserCookieCopyDependencies(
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
    listBrowserProfiles: () => browserSessionRegistry.reloadProfilesForCookieCopy(),
    resolveHostStorage: wslHostBrowserRouteStorage,
    reserveHostPartitions: reserveWslHostBrowserRoutePartitions,
    captureHostEpoch: (environmentId) => {
      const key = clientHostCookieTargetKey(environmentId)
      const epoch = readCookieTargetEpoch(key)
      return () => readCookieTargetEpoch(key) === epoch
    },
    readProfileEpoch: (environmentId, profileId) =>
      readCookieTargetEpoch(clientCookieTargetKey(environmentId, profileId)),
    snapshotPartitionGenerations: snapshotCookieImportPartitionGenerations,
    wasPartitionCleared: wasCookiePartitionClearedSince,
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
