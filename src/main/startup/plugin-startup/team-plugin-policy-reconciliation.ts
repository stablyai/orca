import {
  getActiveTeamCapabilities,
  getActiveTeamProfileScope,
  onTeamCapabilitiesInvalidated
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import type { PluginService } from '../../plugins/plugin-service'
import { BrowserWindow } from 'electron'
import { recordRequiredPluginFailures } from '../../plugins/catalog/required-plugin-failures'
import type { Store } from '../../persistence/loading-store/store'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS as flags } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import type { PluginMarketplaceServicesPair } from './lazy-plugin-marketplace-services'

export function teamPluginPolicySnapshot(): string | undefined {
  const team = getActiveTeamCapabilities()
  const policy = team?.teamPolicy
  const scope = getActiveTeamProfileScope()
  const pluginSettings = [
    policy?.internalCatalogs,
    policy?.internalCatalogAttribution,
    policy?.requiredPlugins,
    policy?.requiredPluginRules,
    policy?.blockedPlugins,
    team?.flags[flags.plugins],
    team?.flags[flags.officialPlugins],
    team?.flags[flags.communityPlugins],
    team?.flags[flags.allowMemberSources]
  ]
  return pluginSettings.some((value) => value !== undefined)
    ? JSON.stringify([scope, policy?.orgIds ?? null, ...pluginSettings])
    : undefined
}

export type WatchTeamPluginPolicyOptions = {
  /** Shared initial discovery promise so an immediate policy wake reuses it instead of queueing a second pass. */
  initialRefresh?: { snapshot: string | undefined; scanId: number; promise: Promise<void> }
  onPolicyChanged?: () => void
}

export function watchTeamPluginPolicy(
  plugins: PluginService,
  getMarketplaceServices: () => Promise<PluginMarketplaceServicesPair>,
  scheduleDelayMs: number,
  store: Store,
  options?: WatchTeamPluginPolicyOptions
): () => void {
  let lastSnapshot: string | undefined = options?.initialRefresh?.snapshot
  let initialInstallPending = true
  let pendingScan: { scanId: number; failed: boolean } | null = null
  let disposed = false
  let lastAttemptAt = 0
  let pending = Promise.resolve()
  let pendingInitialRefresh = options?.initialRefresh ?? null
  let initialRefreshFailed = false
  if (pendingInitialRefresh) {
    void pendingInitialRefresh.promise.catch(() => {
      initialRefreshFailed = true
    })
  }
  let refreshStaleCatalogs: ((staleAfterMs: number) => Promise<void>) | null = null

  const publish = (
    scope: ReturnType<typeof getActiveTeamProfileScope>,
    failures?: readonly string[]
  ): void => {
    if (recordRequiredPluginFailures(scope, failures)) {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send('plugins:changed', {
            contentPacksChanged: false,
            requiredPluginFailuresChanged: true
          })
        }
      }
    }
  }

  const reconcile = (): void => {
    const team = getActiveTeamCapabilities()
    const policy = team?.teamPolicy
    const scope = getActiveTeamProfileScope()
    const snapshot = teamPluginPolicySnapshot()
    const lastDiscovery = plugins.getLastDiscovery()
    const changed = snapshot !== lastSnapshot
    const firstInstallPass = initialInstallPending && snapshot !== undefined
    const recoveryReady = pendingScan?.failed && (lastDiscovery?.scanId ?? 0) > pendingScan.scanId
    const retry =
      (!pendingScan || pendingScan.failed) &&
      Boolean(policy?.requiredPlugins?.length) &&
      Date.now() - lastAttemptAt >= 15 * 60_000
    if (!changed && !firstInstallPass && !recoveryReady && !retry) {
      return
    }
    if (changed) {
      publish(scope)
      options?.onPolicyChanged?.()
    }
    initialInstallPending = false
    lastSnapshot = snapshot
    lastAttemptAt = Date.now()

    const initial =
      firstInstallPass && !changed && !initialRefreshFailed ? pendingInitialRefresh : null
    pendingInitialRefresh = null
    // Revoke activation even if the previous installer is still waiting on its catalog.
    const needsRefresh = changed || !lastDiscovery || (pendingScan?.failed && !recoveryReady)
    const refreshed = initial?.promise ?? (needsRefresh ? plugins.refresh() : undefined)
    pendingScan = null
    if (refreshed && snapshot !== undefined) {
      const scan = { scanId: initial?.scanId ?? plugins.getLatestEnqueuedScanId(), failed: false }
      pendingScan = scan
      // Arm recovery before the installer queue drains, ignoring successes queued before this policy.
      void refreshed.then(
        () => {
          if (pendingScan === scan) {
            pendingScan = null
          }
        },
        () => {
          if (disposed || pendingScan !== scan) {
            return
          }
          scan.failed = true
          if ((plugins.getLastDiscovery()?.scanId ?? 0) > scan.scanId) {
            reconcile()
          }
        }
      )
    }
    pending = Promise.allSettled([pending, refreshed])
      .then(async ([, refresh]) => {
        if (disposed || lastSnapshot !== snapshot) {
          return
        }
        if (refresh.status === 'rejected') {
          throw refresh.reason
        }
        const [
          { marketplace, installer },
          { installRequiredTeamPlugins },
          { createStaleMarketplaceRefresh, MISSING_SNAPSHOT_RETRY_MS },
          { applyPluginConsent }
        ] = await Promise.all([
          getMarketplaceServices(),
          import('../../plugins/catalog/required-team-plugin-installation'),
          import('../../plugins/catalog/plugin-marketplace-stale-refresh'),
          import('../../plugins/activation/plugin-enablement')
        ])
        if (disposed || lastSnapshot !== snapshot) {
          return
        }
        refreshStaleCatalogs ??= createStaleMarketplaceRefresh({
          listSources: () => marketplace.listSources(),
          refreshSource: marketplace.refreshSourceShared
        })
        const refreshStale = refreshStaleCatalogs
        const failures = await installRequiredTeamPlugins(
          marketplace,
          installer,
          plugins,
          () => refreshStale(MISSING_SNAPSHOT_RETRY_MS),
          (pluginKey, reviewedFingerprint, teamRequirementStillApplies) =>
            applyPluginConsent({
              store,
              pluginService: plugins,
              pluginKey,
              reviewedFingerprint,
              decision: 'approve',
              teamRequirementStillApplies
            })
        )
        if (!disposed && lastSnapshot === snapshot) {
          publish(scope, failures)
        }
      })
      .catch((error) => {
        console.warn('[plugins] could not apply the team plugin policy:', error)
      })
  }

  const stopDiscoveryWatch = plugins.onDiscoveryCompleted(({ scanId }) => {
    if (!disposed && pendingScan?.failed && scanId > pendingScan.scanId) {
      reconcile()
    }
  })
  const unsubscribe = onTeamCapabilitiesInvalidated(reconcile)
  let initial: ReturnType<typeof setTimeout> | null = null
  if (scheduleDelayMs <= 0) {
    reconcile()
  } else {
    initial = setTimeout(reconcile, scheduleDelayMs)
    initial.unref?.()
  }
  return () => {
    disposed = true
    stopDiscoveryWatch()
    if (initial) {
      clearTimeout(initial)
    }
    unsubscribe()
    publish(undefined)
  }
}
