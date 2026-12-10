import { allowBackgroundUpdatesAndRules } from '../../../shared/privacy/privacy-policy'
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

export function watchTeamPluginPolicy(
  plugins: PluginService,
  getMarketplaceServices: () => Promise<PluginMarketplaceServicesPair>,
  scheduleDelayMs: number,
  store: Store
): () => void {
  let lastSnapshot: string | undefined
  let disposed = false
  let lastAttemptAt = 0
  let pending = Promise.resolve()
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
    const snapshot =
      policy && pluginSettings.some((value) => value !== undefined)
        ? JSON.stringify([scope, policy.orgIds, ...pluginSettings])
        : undefined
    const changed = snapshot !== lastSnapshot
    const retry = policy?.requiredPlugins?.length && Date.now() - lastAttemptAt >= 15 * 60_000
    if (!changed && !retry) {
      return
    }
    if (changed) {
      publish(scope)
    }
    lastSnapshot = snapshot
    lastAttemptAt = Date.now()
    // Revoke activation even if the previous installer is still waiting on its catalog.
    const refreshed = changed ? plugins.refresh() : undefined
    pending = Promise.allSettled([pending, refreshed])
      .then(async ([, refresh]) => {
        if (
          disposed ||
          lastSnapshot !== snapshot ||
          !allowBackgroundUpdatesAndRules(store.getSettings())
        ) {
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
        if (
          disposed ||
          lastSnapshot !== snapshot ||
          !allowBackgroundUpdatesAndRules(store.getSettings())
        ) {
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
            }),
          () =>
            !disposed &&
            lastSnapshot === snapshot &&
            allowBackgroundUpdatesAndRules(store.getSettings())
        )
        if (!disposed && lastSnapshot === snapshot) {
          publish(scope, failures)
        }
      })
      .catch((error) => {
        console.warn('[plugins] could not apply the team plugin policy:', error)
      })
  }

  const unsubscribe = onTeamCapabilitiesInvalidated(reconcile)
  const unsubscribeSettings = store.onSettingsChanged((updates) => {
    if (updates.privacyModeEnabled === false) {
      lastSnapshot = undefined
      reconcile()
    }
  })
  const initial = setTimeout(reconcile, scheduleDelayMs)
  initial.unref?.()
  return () => {
    disposed = true
    clearTimeout(initial)
    unsubscribe()
    unsubscribeSettings()
    publish(undefined)
  }
}
