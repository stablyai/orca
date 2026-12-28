import type { AppStoreGet, AppStoreSet } from '../types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { yieldToEventLoop } from '../../../../shared/concurrency/event-loop-yield'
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
import {
  claimHostCatalogFence,
  isHostCatalogFenceCurrent,
  isHostCatalogIdentityCurrent,
  isPublishedRepoCatalogCurrent,
  withHostCatalogIdentity
} from '../host-catalog/host-catalog-fence'
import type { RepoSlice } from './repo-state'
import {
  pendingRuntimeRepoCatalogFetch,
  startRuntimeRepoCatalogFetch
} from './repo-catalog-fencing'
import {
  fetchRepoCatalogForTarget,
  filterSetupsForPrunedRepoRows,
  mergeFetchedRepoCatalog,
  reconcileFetchedCatalogWorktreeState,
  reconcileSupersededSshRepos
} from './repo-catalog-merge'
import { getRuntimeTargetHostId } from '../../runtime/rpc/targets/runtime-client-target'
import { mergeFetchedHostProjectCatalog } from '../../../../shared/project/catalog/project-compatibility-host-merge'
import { prepareCatalogIcons, loadCatalogIcons, type PendingIcons } from './runtime-catalog-icons'
import { scheduleSafeAutoForkSync } from './safe-auto-fork-sync'
import { noteLiveRepoCatalogApplied } from './saved-host-catalog-rows'
import { dropReplacedDistroSessionBindings } from './live-catalog-stale-bindings'
import {
  withWslMovedRepoIds,
  withWslMovedSetupScriptDismissals
} from './wsl-moved-repo-ui-retention'

export function createRuntimeRepoCatalogActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<RepoSlice, 'fetchRuntimeEnvironmentRepos'> {
  return {
    fetchRuntimeEnvironmentRepos: async (environmentId, discoverWorkspaces) => {
      set((s) => ({ reposFetchGeneration: s.reposFetchGeneration + 1 }))
      const target = { kind: 'environment' as const, environmentId }
      const targetHostId = getRuntimeTargetHostId(target)
      const fence = claimHostCatalogFence(get, 'repos', target)
      const settleCatalog = startRuntimeRepoCatalogFetch(get, environmentId)
      let finalizedHostRepos: Repo[] = []
      let pendingIcons: PendingIcons | undefined
      try {
        const [catalog, visibilitySnapshot] = await Promise.all([
          fetchRepoCatalogForTarget(
            target,
            get().repos,
            undefined,
            discoverWorkspaces ? { deferInlineIcons: true } : undefined
          ),
          readRuntimeWorktreeVisibilitySnapshot(environmentId)
        ])
        const visibilityDefaults = visibilitySnapshot.defaults
        set((s) => {
          if (!isHostCatalogFenceCurrent(get, fence)) {
            return s
          }
          // Why: skip merging a runtime env removed while this Connect-flow fetch was in flight, so purged repos aren't re-added (#8881).
          if (isRemovedRuntimeHostId(catalog.hostId, s.removedRuntimeEnvironmentIds)) {
            return s
          }
          const collectIcons = prepareCatalogIcons(catalog, s)
          const previousBaseRepos = restoreBaseRepoOrder(s.repos, s.baseRepoOrderIdentities)
          const result = mergeFetchedRepoCatalog(catalog, previousBaseRepos)
          const reconciliation = reconcileSupersededSshRepos(result.repos, s)
          const web = isWebClientLocation()
          const webCanonical =
            web && catalog.canonicalProjectOrder !== undefined
              ? normalizeCanonicalProjectOrder(catalog.canonicalProjectOrder)
              : null
          const effectiveCanonical = webCanonical ?? s.canonicalProjectOrder
          const baseRepos =
            web && effectiveCanonical.length === 0
              ? applyServerBaseOrderForHost(reconciliation.repos, catalog.repos, result.hostId)
              : reconciliation.repos
          const nextBaseOrderIdentities = captureBaseRepoOrderIdentities(baseRepos)
          const finalizedRepos = applyRepoOrderPreservingCurrentRef(
            baseRepos,
            s.repos,
            s.manualRepoOrder,
            effectiveCanonical
          )
          const validRepoIds = new Set(finalizedRepos.map((repo) => repo.id))
          const validRepoHostIdentities = new Set(finalizedRepos.map(getRepoHostIdentity))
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
          finalizedHostRepos = finalizedRepos.filter(
            (repo) => getRepoExecutionHostId(repo) === result.hostId
          )
          pendingIcons = collectIcons?.({
            repos: finalizedHostRepos,
            projects: mergedProjectCompatibility.projects
          })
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
            ...(visibilityDefaults === undefined
              ? {}
              : {
                  worktreeVisibilityDefaultsByHost: {
                    ...s.worktreeVisibilityDefaultsByHost,
                    [targetHostId]: visibilityDefaults
                  }
                }),
            ...(visibilityDefaults !== undefined && s.settings
              ? s.settings.activeRuntimeEnvironmentId === environmentId
                ? visibilityDefaults
                  ? {
                      settings: {
                        ...s.settings,
                        worktreeVisibilityDefaults: visibilityDefaults
                      },
                      worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: environmentId,
                      worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId:
                        visibilitySnapshot.sourceDefaultsSupported ? environmentId : null
                    }
                  : {
                      settings: Object.fromEntries(
                        Object.entries(s.settings).filter(
                          ([key]) => key !== 'worktreeVisibilityDefaults'
                        )
                      ) as GlobalSettings,
                      worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: null,
                      worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: null
                    }
                : {}
              : {}),
            pendingSshRepoReadoptions: reconciliation.pendingReadoptions,
            ...reconcileFetchedCatalogWorktreeState(
              s,
              catalog,
              finalizedRepos,
              reconciliation.pendingReadoptions
            ),
            ...mergedProjectCompatibility,
            activeRepoId:
              s.activeRepoId && validRepoIds.has(s.activeRepoId) ? s.activeRepoId : null,
            filterRepoIds: retainValidFilterRepoIds(
              s.filterRepoIds,
              withWslMovedRepoIds(validRepoIds, s.wslMovedProjects)
            ),
            setupScriptPromptDismissedRepoIds: withWslMovedSetupScriptDismissals(
              s.setupScriptPromptDismissedRepoIds,
              filterSetupScriptPromptDismissalsToValidRepos(
                s.setupScriptPromptDismissedRepoIds,
                validRepoHostIdentities
              ),
              s.wslMovedProjects
            )
          }
        })
        if (isHostCatalogFenceCurrent(get, fence)) {
          noteLiveRepoCatalogApplied(get, targetHostId)
          dropReplacedDistroSessionBindings(set, get, targetHostId, catalog.repos)
          scheduleSafeAutoForkSync(finalizedHostRepos)
        }
      } catch (err) {
        console.error(`Failed to fetch repos for runtime environment ${environmentId}:`, err)
      } finally {
        settleCatalog()
      }
      if (!discoverWorkspaces) {
        return finalizedHostRepos
      }
      // Let React publish the new viewport before choosing the first projects.
      await yieldToEventLoop()
      // A repo-only read can replace this catalog without refreshing worktrees, groups or folders.
      await pendingRuntimeRepoCatalogFetch(get, environmentId)
      const state = get()
      if (!isHostCatalogIdentityCurrent(state, fence)) {
        return []
      }
      const repos = isHostCatalogFenceCurrent(get, fence)
        ? finalizedHostRepos
        : state.repos.filter((repo) => getRepoExecutionHostId(repo) === targetHostId)
      try {
        await discoverWorkspaces(repos)
      } finally {
        if (pendingIcons?.size) {
          void loadCatalogIcons(
            environmentId,
            pendingIcons,
            () => isPublishedRepoCatalogCurrent(get(), fence),
            set
          ).catch((error) => console.warn('Failed to load runtime project icons:', error))
        }
      }
      return finalizedHostRepos
    }
  }
}
