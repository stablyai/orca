import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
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
import { reconcileCatalogRows } from '../../../../shared/collections/catalog-row-reconcile'
import { retainValidFilterRepoIds } from './repo-filter-selection'
import { mergeSshRepoReadoptions, reconcileReadoptedSshRepoRows } from './superseded-ssh-repo-rows'
import { getRepoHostIdentity } from '../../../../shared/repository/repo-host-identity'
import { runtimeTargetForOwnerEnvironment } from '../../runtime/rpc/targets/runtime-client-target'
import { filterSetupScriptPromptDismissalsToValidRepos } from '@/runtime/repo-hooks/setup-script-prompt'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isRemovedRuntimeHostId } from '../host-catalog/removed-runtime-host-rows'
import type { LocalRepoCatalogFetchOutcome } from './repo-catalog-fencing'
import type { RepoSlice } from './repo-state'
import { arrayElementsUnchanged } from '../../lib/catalog-reconciliation/catalog-identity'
import {
  awaitLatestLocalRepoCatalogFetch,
  startLocalRepoCatalogFetch
} from './repo-catalog-fencing'
import {
  claimHostCatalogFence,
  isHostCatalogFenceCurrent,
  withHostCatalogIdentity
} from '../host-catalog/host-catalog-fence'
import {
  fetchRepoCatalogForTarget,
  filterSetupsForPrunedRepoRows,
  mergeFetchedRepoCatalog,
  reconcileFetchedCatalogWorktreeState,
  reconcileReadoptedSshWorktreeState,
  reconcileSupersededSshRepos
} from './repo-catalog-merge'
import {
  getProjectHostSetupOwnerKey,
  mergeProjectHostSetupCompatibility,
  projectCompatibilityFromRepos
} from '../../../../shared/project/catalog/project-compatibility-merge'
import { mergeFetchedHostProjectCatalog } from '../../../../shared/project/catalog/project-compatibility-host-merge'
import { scheduleSafeAutoForkSync } from './safe-auto-fork-sync'
import {
  withWslMovedRepoIds,
  withWslMovedSetupScriptDismissals
} from './wsl-moved-repo-ui-retention'

export function createRepoCatalogActions(
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): Pick<RepoSlice, 'recordSshRepoReadoptions' | 'fetchRepos' | 'awaitLocalRepoCatalogSettlement'> {
  return {
    recordSshRepoReadoptions: (readoptions) =>
      set((s) => {
        // Why: SshPane importConfig() often reports [] on every Manage-pane open.
        if (readoptions.length === 0 && s.pendingSshRepoReadoptions.length === 0) {
          return s
        }
        const pendingSshRepoReadoptions = mergeSshRepoReadoptions(
          s.pendingSshRepoReadoptions,
          readoptions
        )
        const reconciliation = reconcileReadoptedSshRepoRows(s.repos, pendingSshRepoReadoptions)
        const repos = reconciliation.repos
        const worktreeState = reconcileReadoptedSshWorktreeState(
          s,
          pendingSshRepoReadoptions,
          reconciliation.pendingReadoptions
        )
        const remainingSetups = filterSetupsForPrunedRepoRows(s.projectHostSetups, s.repos, repos)
        const compatibility = mergeProjectHostSetupCompatibility(
          projectCompatibilityFromRepos(repos),
          {
            projects: s.projects,
            setups: remainingSetups
          }
        )
        // All-repos readoption cannot use host-scoped merge. Reconcile always-allocating compat results to preserve unchanged catalog arrays and avoid selector churn.
        const projects = reconcileCatalogRows(
          s.projects,
          compatibility.projects,
          (project) => project.id
        )
        const projectHostSetups = reconcileCatalogRows(
          s.projectHostSetups,
          compatibility.projectHostSetups,
          getProjectHostSetupOwnerKey
        )
        return {
          repos,
          pendingSshRepoReadoptions: reconciliation.pendingReadoptions,
          ...worktreeState,
          projects,
          projectHostSetups
        }
      }),

    fetchRepos: async (options) => {
      const target = runtimeTargetForOwnerEnvironment(options.runtimeEnvironmentId)
      const settleLocalCatalog: (outcome: LocalRepoCatalogFetchOutcome) => void =
        target.kind === 'local' ? startLocalRepoCatalogFetch(get) : () => undefined
      let localCatalogOutcome: LocalRepoCatalogFetchOutcome = { status: 'fulfilled' }
      // Why: overlapping repos:changed fetches can resolve out of order; a stale one must not overwrite a newer result and resurrect deleted projects (#7020).
      set((s) => ({ reposFetchGeneration: s.reposFetchGeneration + 1 }))
      const fence = claimHostCatalogFence(get, 'repos', target)
      try {
        const catalog = await fetchRepoCatalogForTarget(
          target,
          get().repos,
          get().githubSourceCollections
        )
        // A newer same-host fetch or a replaced connection superseded us — drop this stale result.
        if (!isHostCatalogFenceCurrent(get, fence)) {
          return
        }
        let finalizedHostRepos: Repo[] = []
        set((s) => {
          // Why: an in-flight fetch for a just-removed env would re-add purged repos and stick; skip only when the env was tombstoned, not merely unhydrated (#8881).
          if (isRemovedRuntimeHostId(catalog.hostId, s.removedRuntimeEnvironmentIds)) {
            return s
          }
          // Why: re-adoption leaves a stale row on the old SSH target id (a ghost that fails "SSH target not found"); drop rows a live-host sibling supersedes.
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
          const prunedRepos = applyRepoOrderPreservingCurrentRef(
            baseRepos,
            s.repos,
            s.manualRepoOrder,
            effectiveCanonical
          )
          const validRepoIds = new Set(prunedRepos.map((repo) => repo.id))
          const validRepoHostIdentities = new Set(prunedRepos.map(getRepoHostIdentity))
          const mergedProjectCompatibility = mergeFetchedHostProjectCatalog({
            previous: {
              projects: s.projects,
              projectHostSetups: filterSetupsForPrunedRepoRows(
                s.projectHostSetups,
                result.repos,
                prunedRepos
              )
            },
            fetched: catalog.projectHostSetupCompatibility,
            repos: prunedRepos,
            hostId: result.hostId
          })
          finalizedHostRepos = prunedRepos.filter(
            (repo) => getRepoExecutionHostId(repo) === result.hostId
          )
          const repoCatalogByHost = withHostCatalogIdentity(
            s.repoCatalogByHost,
            catalog.hostId,
            fence
          )
          return {
            repos: prunedRepos,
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
              prunedRepos,
              reconciliation.pendingReadoptions
            ),
            ...mergedProjectCompatibility,
            ...(arrayElementsUnchanged(prunedRepos, s.repos)
              ? {}
              : { folderWorkspacePathStatuses: {} }),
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
        scheduleSafeAutoForkSync(finalizedHostRepos)
      } catch (err) {
        localCatalogOutcome = { status: 'rejected', reason: err }
        console.error('Failed to fetch repos:', err)
        if (options.throwOnError) {
          throw err
        }
      } finally {
        settleLocalCatalog(localCatalogOutcome)
      }
    },

    awaitLocalRepoCatalogSettlement: () => awaitLatestLocalRepoCatalogFetch(get)
  }
}
