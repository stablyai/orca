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
  initialRefresh?: { snapshot: string | undefined; promise: Promise<void> }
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
  let pendingRecovery: { snapshot: string; minGeneration: number } | null = null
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
    const currentGeneration = plugins.getDiscoveryGeneration?.() ?? 0
    const changed = snapshot !== lastSnapshot
    const firstInstallPass = initialInstallPending && snapshot !== undefined
    const recoveryReady =
      pendingRecovery !== null &&
      pendingRecovery.snapshot === snapshot &&
      currentGeneration > pendingRecovery.minGeneration
    const retry =
      Boolean(policy?.requiredPlugins?.length) && Date.now() - lastAttemptAt >= 15 * 60_000
    if (!changed && !firstInstallPass && !recoveryReady && !retry) {
      return
    }
    if (changed) {
      publish(scope)
      options?.onPolicyChanged?.()
    }
    initialInstallPending = false
    pendingRecovery = null
    lastSnapshot = snapshot
    lastAttemptAt = Date.now()
    // Revoke activation even if the previous installer is still waiting on its catalog.
    let refreshed: Promise<void> | undefined
    if (changed) {
      pendingInitialRefresh = null
      refreshed = plugins.refresh()
    } else if (firstInstallPass) {
      if (
        pendingInitialRefresh &&
        !initialRefreshFailed &&
        pendingInitialRefresh.snapshot === snapshot
      ) {
        refreshed = pendingInitialRefresh.promise
      } else if (currentGeneration === 0) {
        refreshed = plugins.refresh()
      }
      pendingInitialRefresh = null
    } else if (!recoveryReady && currentGeneration === 0) {
      refreshed = plugins.refresh()
    }
    // Observe discovery failure independently of the installer queue so recovery never misses a refresh finishing before an older installer.
    if (refreshed && snapshot !== undefined) {
      const expectedSnapshot = snapshot
      void refreshed.catch(() => {
        if (disposed || lastSnapshot !== expectedSnapshot) {
          return
        }
        if ((plugins.getDiscoveryGeneration?.() ?? 0) > currentGeneration) {
          reconcile()
          return
        }
        pendingRecovery = { snapshot: expectedSnapshot, minGeneration: currentGeneration }
      })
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

  const stopDiscoveryWatch =
    plugins.onDiscoveryCompleted?.(({ generation }) => {
      if (
        !disposed &&
        pendingRecovery !== null &&
        pendingRecovery.snapshot === lastSnapshot &&
        generation > pendingRecovery.minGeneration
      ) {
        reconcile()
      }
    }) ?? null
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
    stopDiscoveryWatch?.()
    if (initial) {
      clearTimeout(initial)
    }
    unsubscribe()
    publish(undefined)
  }
}
