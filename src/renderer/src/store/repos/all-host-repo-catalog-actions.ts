import type { AppStoreGet, AppStoreSet } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  canonicalProjectOrdersEqual,
  normalizeCanonicalProjectOrder
} from '../../../../shared/project-order-file/canonical-project-order'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  applyRepoOrderPreservingCurrentRef,
  applyServerBaseOrderForHost,
  captureBaseRepoOrderIdentities,
  restoreBaseRepoOrder
} from './repo-base-order'
import { retainValidFilterRepoIds } from './repo-filter-selection'
import { readRuntimeWorktreeVisibilitySnapshot } from '../slices/settings/worktree-visibility-owner-settings'
import { getRepoHostIdentity } from '../../../../shared/repository/repo-host-identity'
import { filterSetupScriptPromptDismissalsToValidRepos } from '@/runtime/repo-hooks/setup-script-prompt'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isRemovedRuntimeHostId } from '../host-catalog/removed-runtime-host-rows'
import type { FetchedRepoCatalog } from './repo-catalog-merge'
import type { LocalRepoCatalogFetchOutcome } from './repo-catalog-fencing'
import type { RepoSlice } from './repo-state'
import { arrayElementsUnchanged } from '../../lib/catalog-reconciliation/catalog-identity'
import {
  latestAllHostRepoCatalogGenerationByStore,
  startLocalRepoCatalogFetch,
  startRuntimeRepoCatalogFetch
} from './repo-catalog-fencing'
import {
  claimHostCatalogFence,
  isHostCatalogFenceCurrent,
  loadRuntimeHostCatalogs,
  withHostCatalogIdentity,
  type HostCatalogFence
} from '../host-catalog/host-catalog-fence'
import {
  fetchRepoCatalogForTarget,
  filterSetupsForPrunedRepoRows,
  filterTrustedOrcaHooksToValidRepos,
  mergeFetchedRepoCatalog,
  reconcileFetchedCatalogWorktreeState,
  reconcileSupersededSshRepos
} from './repo-catalog-merge'
import { getRuntimeTargetHostId } from '../../runtime/rpc/targets/runtime-client-target'
import { mergeFetchedHostProjectCatalog } from '../../../../shared/project/catalog/project-compatibility-host-merge'
import { scheduleSafeAutoForkSync } from './safe-auto-fork-sync'
import { noteLiveRepoCatalogApplied } from './saved-host-catalog-rows'
import { dropReplacedDistroSessionBindings } from './live-catalog-stale-bindings'
import {
  withWslMovedRepoIds,
  withWslMovedSetupScriptDismissals
} from './wsl-moved-repo-ui-retention'

export function createAllHostRepoCatalogActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<RepoSlice, 'fetchReposForAllHosts'> {
  return {
    fetchReposForAllHosts: async (options) => {
      const hostRefreshes: Promise<void>[] = []
      const settleLocalCatalog = startLocalRepoCatalogFetch(get)
      const skipRemoteHosts = options?.remoteHosts === 'skip'
      let generation = 0
      set((s) => {
        generation = s.reposFetchGeneration + 1
        return { reposFetchGeneration: generation }
      })
      if (!skipRemoteHosts) {
        latestAllHostRepoCatalogGenerationByStore.set(get, generation)
      }
      const isCurrent = (fence: HostCatalogFence): boolean =>
        (fence.target.kind === 'local' ||
          latestAllHostRepoCatalogGenerationByStore.get(get) === generation) &&
        isHostCatalogFenceCurrent(get, fence)
      // Load local/all runtime catalogs fail-soft or all-host sidebars lose projects from unfocused hosts.
      const applyCatalog = (catalog: FetchedRepoCatalog, fence: HostCatalogFence): boolean => {
        // Why: a concurrent refresh or a replaced connection must not let an older catalog resurrect a migrated SSH owner.
        if (!isCurrent(fence)) {
          return false
        }
        let hostRepos: Repo[] = []
        set((s) => {
          // Why: skip a catalog whose env was tombstoned mid-load (removed), not one merely absent from the not-yet-hydrated saved list (#8881).
          if (isRemovedRuntimeHostId(catalog.hostId, s.removedRuntimeEnvironmentIds)) {
            return s
          }
          const previousBaseRepos = restoreBaseRepoOrder(s.repos, s.baseRepoOrderIdentities)
          const result = mergeFetchedRepoCatalog(catalog, previousBaseRepos)
          const reconciliation = reconcileSupersededSshRepos(result.repos, s)
          const web = isWebClientLocation()
          const webCanonical =
            web && catalog.canonicalProjectOrder !== undefined
              ? normalizeCanonicalProjectOrder(catalog.canonicalProjectOrder)
              : null
          const effectiveCanonical = webCanonical ?? s.canonicalProjectOrder
          const serverBaseHostId =
            web && catalog.repos.length > 0
              ? getRepoExecutionHostId(catalog.repos[0]!)
              : result.hostId
          const baseRepos =
            web && effectiveCanonical.length === 0
              ? applyServerBaseOrderForHost(reconciliation.repos, catalog.repos, serverBaseHostId)
              : reconciliation.repos
          const nextBaseOrderIdentities = captureBaseRepoOrderIdentities(baseRepos)
          const finalizedRepos = applyRepoOrderPreservingCurrentRef(
            baseRepos,
            s.repos,
            s.manualRepoOrder,
            effectiveCanonical
          )
          const mergedProjectCompatibility = mergeFetchedHostProjectCatalog({
            previous: {
              projects: s.projects,
              projectHostSetups: filterSetupsForPrunedRepoRows(
                s.projectHostSetups,
                result.repos,
                finalizedRepos
              )
            },
            fetched: catalog.projectHostSetupCompatibility,
            repos: finalizedRepos,
            hostId: result.hostId
          })
          hostRepos = finalizedRepos.filter(
            (repo) => getRepoExecutionHostId(repo) === result.hostId
          )
          const repoCatalogByHost = withHostCatalogIdentity(
            s.repoCatalogByHost,
            catalog.hostId,
            fence
          )
          return {
            repos: finalizedRepos,
            baseRepoOrderIdentities: nextBaseOrderIdentities,
            ...(webCanonical !== null &&
            !canonicalProjectOrdersEqual(s.canonicalProjectOrder, webCanonical)
              ? {
                  canonicalProjectOrder: webCanonical,
                  canonicalProjectOrderActive: webCanonical.length > 0
                }
              : {}),
            ...(repoCatalogByHost === s.repoCatalogByHost ? {} : { repoCatalogByHost }),
            pendingSshRepoReadoptions: reconciliation.pendingReadoptions,
            ...reconcileFetchedCatalogWorktreeState(
              s,
              catalog,
              finalizedRepos,
              reconciliation.pendingReadoptions
            ),
            ...mergedProjectCompatibility,
            ...(arrayElementsUnchanged(finalizedRepos, s.repos)
              ? {}
              : { folderWorkspacePathStatuses: {} }),
            activeRepoId: s.activeRepoId,
            filterRepoIds: s.filterRepoIds,
            setupScriptPromptDismissedRepoIds: s.setupScriptPromptDismissedRepoIds
          }
        })
        noteLiveRepoCatalogApplied(get, catalog.hostId)
        dropReplacedDistroSessionBindings(set, get, catalog.hostId, catalog.repos)
        // Why: keep the safe-auto fork sync (as fetchRepos does) so cold-start, which now routes here, still updates safe-auto forks.
        scheduleSafeAutoForkSync(hostRepos)
        if (options?.onHostLoaded) {
          const onHostLoaded = options.onHostLoaded
          hostRefreshes.push(
            Promise.resolve()
              .then(async () => {
                if (isCurrent(fence)) {
                  await onHostLoaded(catalog.hostId)
                }
              })
              .catch((err: unknown) => {
                console.warn(`Failed to refresh worktrees for host ${catalog.hostId}:`, err)
              })
          )
        }
        return true
      }
      const validateRepoScopedUi = (): void => {
        set((s) => {
          const validRepoIds = new Set(s.repos.map((repo) => repo.id))
          const validRepoHostIdentities = new Set(s.repos.map(getRepoHostIdentity))
          // A moved repo's host may be the catalog that didn't load (e.g. its WSL environment).
          const retainedRepoIds = withWslMovedRepoIds(validRepoIds, s.wslMovedProjects)
          return {
            activeRepoId:
              s.activeRepoId && validRepoIds.has(s.activeRepoId) ? s.activeRepoId : null,
            filterRepoIds: retainValidFilterRepoIds(s.filterRepoIds, retainedRepoIds),
            setupScriptPromptDismissedRepoIds: withWslMovedSetupScriptDismissals(
              s.setupScriptPromptDismissedRepoIds,
              filterSetupScriptPromptDismissalsToValidRepos(
                s.setupScriptPromptDismissedRepoIds,
                validRepoHostIdentities
              ),
              s.wslMovedProjects
            ),
            trustedOrcaHooks: filterTrustedOrcaHooksToValidRepos(
              s.trustedOrcaHooks,
              retainedRepoIds
            )
          }
        })
      }

      // Local first so local repos are present even if a remote fetch stalls.
      let failed = false
      let localCatalogOutcome: LocalRepoCatalogFetchOutcome = { status: 'fulfilled' }
      const localFence = claimHostCatalogFence(get, 'repos', { kind: 'local' })
      try {
        if (
          !applyCatalog(
            await fetchRepoCatalogForTarget(
              { kind: 'local' },
              get().repos,
              get().githubSourceCollections
            ),
            localFence
          )
        ) {
          failed = true
        }
      } catch (err) {
        failed = true
        localCatalogOutcome = { status: 'rejected', reason: err }
        console.error('Failed to fetch local repos for all-host load:', err)
      }
      // Why: startup hydration needs the newest local catalog, not unreachable remote hosts.
      settleLocalCatalog(localCatalogOutcome)
      if (skipRemoteHosts) {
        await Promise.all(hostRefreshes)
        return
      }
      // Why: a newer all-host refresh cancels this load's older remote catalogs; a local-only refresh does not.
      if (latestAllHostRepoCatalogGenerationByStore.get(get) !== generation) {
        await Promise.all(hostRefreshes)
        return
      }

      // Merge hosts as they resolve; unreachable peers can wait a full timeout and parallel loads must not clobber.
      await loadRuntimeHostCatalogs(
        get,
        'repos',
        async (target, fence) => {
          const settleCatalog = startRuntimeRepoCatalogFetch(get, target.environmentId)
          try {
            const [catalogResult, visibilitySnapshot] = await Promise.all([
              fetchRepoCatalogForTarget(target, get().repos, get().githubSourceCollections).then(
                (catalog) => ({ ok: true as const, catalog }),
                (error: unknown) => ({ ok: false as const, error })
              ),
              readRuntimeWorktreeVisibilitySnapshot(target.environmentId)
            ])
            const visibilityDefaults = visibilitySnapshot.defaults
            const hostId = getRuntimeTargetHostId(target)
            if (visibilityDefaults !== undefined && isCurrent(fence)) {
              set((state) =>
                isRemovedRuntimeHostId(hostId, state.removedRuntimeEnvironmentIds)
                  ? state
                  : {
                      worktreeVisibilityDefaultsByHost: {
                        ...state.worktreeVisibilityDefaultsByHost,
                        [hostId]: visibilityDefaults
                      },
                      // Why: the settings page mirrors only the default host's source-defaults support.
                      ...(state.settings?.activeRuntimeEnvironmentId === target.environmentId
                        ? {
                            worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId:
                              visibilitySnapshot.sourceDefaultsSupported
                                ? target.environmentId
                                : null
                          }
                        : {})
                    }
              )
            }
            if (catalogResult.ok) {
              if (!applyCatalog(catalogResult.catalog, fence)) {
                failed = true
              }
            } else {
              failed = true
              console.warn(
                `Skipped repos for runtime environment ${target.environmentId}:`,
                catalogResult.error
              )
            }
          } finally {
            settleCatalog()
          }
        },
        () => latestAllHostRepoCatalogGenerationByStore.get(get) === generation
      )
      await Promise.all(hostRefreshes)
      // Validate saved repo UI only after all hosts answer; local-first paint otherwise erases offline-runtime filters.
      if (!failed && get().reposFetchGeneration === generation) {
        validateRepoScopedUi()
      }
    }
  }
}
