import {
  getActiveTeamCapabilities,
  getActiveTeamProfileScope,
  onTeamCapabilitiesInvalidated
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import type { PluginService } from '../../plugins/plugin-service'
import type { PluginLockEntry } from '../../../shared/plugins/installation/plugin-install-lockfile'
import type {
  PluginMarketplaceInstallPreview,
  PluginMarketplacePreviewIdentity
} from '../../plugins/catalog/plugin-marketplace-installer'
import { BrowserWindow } from 'electron'
import { recordRequiredPluginFailures } from '../../plugins/catalog/required-plugin-failures'
import type { Store } from '../../persistence/loading-store/store'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS as flags } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import { isPluginSystemEffectivelyEnabled } from './idle-plugin-inventory'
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

type PendingApproval = PluginMarketplacePreviewIdentity &
  Pick<PluginMarketplaceInstallPreview, 'contentHash' | 'consentFingerprint' | 'source'> & {
    required: () => boolean
    scanId: number
  }

type RequiredPreview = PluginMarketplacePreviewIdentity & { source?: PendingApproval['source'] }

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
  let policyRevision = 0
  let initialInstallPending = true
  let pendingScan: { scanId: number; inFlight: boolean } | null = null
  let disposed = false
  let lastAttemptAt = 0
  let pending = Promise.resolve()
  const pendingApprovals = new Map<string, PendingApproval>()
  let pendingInitialRefresh = options?.initialRefresh ?? null
  let initialRefreshFailed = false
  void pendingInitialRefresh?.promise.catch(() => {
    initialRefreshFailed = true
  })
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

  const currentDiscovery = () => {
    const last = plugins.getCurrentDiscovery()
    return last?.enabled === isPluginSystemEffectivelyEnabled(store.getSettings()) ? last : null
  }

  const reconcile = (): void => {
    const policy = getActiveTeamCapabilities()?.teamPolicy
    const scope = getActiveTeamProfileScope()
    const snapshot = teamPluginPolicySnapshot()
    const discovery = currentDiscovery()
    const changed = snapshot !== lastSnapshot
    const firstInstallPass = initialInstallPending && snapshot !== undefined
    const recoveryReady = pendingScan && discovery && discovery.scanId >= pendingScan.scanId
    const retry =
      !pendingScan?.inFlight &&
      Boolean(policy?.requiredPlugins?.length) &&
      Date.now() - lastAttemptAt >= 15 * 60_000
    if (!changed && !firstInstallPass && !recoveryReady && !retry) {
      return
    }
    if (changed) {
      policyRevision += 1
      for (const [key, approval] of pendingApprovals) {
        if (!approval.required() || policy?.blockedPlugins?.includes(key)) {
          pendingApprovals.delete(key)
        }
      }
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
    if (initial || changed || !discovery || (pendingScan && !recoveryReady)) {
      const refreshed = initial?.promise ?? plugins.refresh()
      const scan = { scanId: initial?.scanId ?? plugins.getLatestEnqueuedScanId(), inFlight: true }
      pendingScan = scan
      // Keep the scan floor across failures and superseded successes, including timed retries.
      const settled = (): void => {
        if (disposed || pendingScan !== scan) {
          return
        }
        scan.inFlight = false
        if ((currentDiscovery()?.scanId ?? 0) >= scan.scanId) {
          reconcile()
        }
      }
      void refreshed.then(settled, (error) => {
        console.warn('[plugins] could not refresh the team plugin policy:', error)
        settled()
      })
      return
    }
    pendingScan = null
    if (snapshot === undefined) {
      return
    }

    const revision = policyRevision
    const policyIsCurrent = (): boolean => !disposed && revision === policyRevision
    const stillAllowed = (): boolean =>
      policyIsCurrent() && currentDiscovery()?.enablementRevision === discovery.enablementRevision
    const installation = pending
      .then(async () => {
        if (!stillAllowed()) {
          return
        }
        const [
          { marketplace, installer },
          { installRequiredTeamPlugins },
          { enableIfDataPlugin },
          { marketplaceInstallOf },
          { createStaleMarketplaceRefresh, MISSING_SNAPSHOT_RETRY_MS },
          { applyPluginConsent, pluginConsentRevision }
        ] = await Promise.all([
          getMarketplaceServices(),
          import('../../plugins/catalog/required-team-plugin-installation'),
          import('../../plugins/catalog/plugin-one-click-enable'),
          import('../../plugins/catalog/plugin-marketplace-install-origin'),
          import('../../plugins/catalog/plugin-marketplace-stale-refresh'),
          import('../../plugins/activation/plugin-enablement')
        ])
        if (!stillAllowed()) {
          return
        }
        refreshStaleCatalogs ??= createStaleMarketplaceRefresh({
          listSources: () => marketplace.listSources(),
          refreshSource: marketplace.refreshSourceShared
        })
        const refreshStale = refreshStaleCatalogs
        const matchesInstall = (key: string, entry?: PluginLockEntry): boolean => {
          const approval = pendingApprovals.get(key)
          const source = marketplaceInstallOf(entry ?? null)
          return (
            approval?.required() === true &&
            !policy?.blockedPlugins?.includes(key) &&
            entry?.contentHash === approval.contentHash &&
            entry.consentFingerprint === approval.consentFingerprint &&
            entry.resolvedCommit === approval.resolvedCommit &&
            source?.sourceId === approval.marketplaceSourceId &&
            source.marketplace.resolvedCommit === approval.marketplaceCommit &&
            source.plugin.url === approval.source.url &&
            source.plugin.ref === approval.source.ref &&
            source.plugin.path === approval.source.path
          )
        }
        const approve = async (pluginKey: string, reviewedFingerprint: string): Promise<void> => {
          await applyPluginConsent({
            store,
            pluginService: plugins,
            pluginKey,
            reviewedFingerprint,
            decision: 'approve',
            teamRequirementStillApplies: (entry) =>
              stillAllowed() && matchesInstall(pluginKey, entry)
          })
          if (plugins.options.getPluginConsents()[pluginKey] === reviewedFingerprint) {
            pendingApprovals.delete(pluginKey)
          }
        }
        // A compliant lock entry suppresses reinstallation, even when its discovery failed.
        if (discovery.enabled && pendingApprovals.size) {
          const lock = await installer.readInstallLockfile()
          for (const [pluginKey, approval] of pendingApprovals) {
            if (!stillAllowed()) {
              return
            }
            if (discovery.scanId < approval.scanId) {
              continue
            }
            const plugin = plugins.findValidPlugin(pluginKey)
            if (!matchesInstall(pluginKey, lock.plugins[pluginKey])) {
              pendingApprovals.delete(pluginKey)
            } else if (plugin?.contentHash === approval.contentHash) {
              const { needsReview } = await enableIfDataPlugin({
                pluginKey,
                installedFingerprint: approval.consentFingerprint,
                findValidPlugin: () => plugin,
                approve
              })
              if (needsReview) {
                pendingApprovals.delete(pluginKey)
              }
            }
          }
        }
        const scopedInstaller: typeof installer = Object.create(installer)
        scopedInstaller.install = async (preview: RequiredPreview, options) => {
          const required = options?.stillAllowed
          const allowed = () => stillAllowed() && required?.() !== false
          if (!allowed()) {
            throw new Error('Required plugin installation was superseded')
          }
          const consentRevision = pluginConsentRevision(store, preview.pluginKey)
          const result = await installer.install(preview, { ...options, stillAllowed: allowed })
          // Data releases can share a fingerprint, even across repositories.
          if (result.ok && !result.repositoryMoved && preview.source && required?.()) {
            pendingApprovals.set(result.pluginKey, {
              ...result,
              source: { ...preview.source },
              marketplaceSourceId: preview.marketplaceSourceId,
              marketplaceCommit: preview.marketplaceCommit,
              resolvedCommit: preview.resolvedCommit,
              scanId: plugins.getLatestEnqueuedScanId() + 1,
              required: () =>
                required() && pluginConsentRevision(store, result.pluginKey) === consentRevision
            })
          }
          return result
        }
        const failures = await installRequiredTeamPlugins(
          marketplace,
          scopedInstaller,
          plugins,
          () => (stillAllowed() ? refreshStale(MISSING_SNAPSHOT_RETRY_MS) : Promise.resolve()),
          approve
        )
        if (stillAllowed()) {
          publish(scope, failures)
        }
      })
      .catch((error) => {
        console.warn('[plugins] could not apply the team plugin policy:', error)
      })
      .finally(() => {
        if (pending === installation && policyIsCurrent() && !pendingScan) {
          const current = stillAllowed()
          if (!current || pendingApprovals.size) {
            const last = current && !discovery.enabled ? currentDiscovery() : discovery
            pendingScan = { scanId: (last ?? discovery).scanId + 1, inFlight: false }
            reconcile()
          }
        }
      })
    pending = installation
  }

  const stopDiscoveryWatch = plugins.onDiscoveryCompleted(({ scanId }) => {
    if (!disposed && pendingScan && !pendingScan.inFlight && scanId >= pendingScan.scanId) {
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
