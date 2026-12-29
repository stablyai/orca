import { isProjectGroupHookTrustKey } from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { setPendingLaunchReadoptions } from '@/store/native-chat/drafts/native-chat-launch-draft-source'
import { continueReadoptedLaunchDrafts } from '@/store/native-chat/drafts/native-chat-launch-draft-continuity'
import type { AppState } from '../types'
import type { SshRepoReadoption } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { ProjectHostSetup } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { DeferredCatalogIcons } from '../../../../shared/repository/appearance/deferred-catalog-icons'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import {
  projectHostSetupProjectionFromRepos,
  type ProjectHostSetupProjection
} from '../../../../shared/project/host-setup/project-host-setup-projection'
import {
  reconcileReadoptedSshRepoRows,
  type SshRepoReconciliation
} from './superseded-ssh-repo-rows'

import { withoutSshReposOnServer } from './converted-ssh-host-rows'
import { reconcileReadoptedSshWorktreesByRepo } from './readopted-ssh-worktree-rows'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { adoptFromEndpoint } from '../host-catalog/endpoint-catalog-adoption'
import { getRuntimeTargetHostId } from '../../runtime/rpc/targets/runtime-client-target'
import {
  CATALOG_READ_TIMEOUTS,
  fetchProjectHostSetupCompatibility
} from '../projects/project-host-routing'
import { mergeFetchedReposForHost } from './repo-catalog-identity'
import { dropWorktreeRowsOfDroppedRepos } from './dropped-repo-worktree-rows'
import { getRepoHostIdentity } from '../../../../shared/repository/repo-host-identity'
import { withoutPendingRuntimeRepoRemovals } from './pending-runtime-repo-removals'

export type FetchedRepoCatalog = DeferredCatalogIcons & {
  repos: readonly Repo[]
  canonicalProjectOrder?: readonly string[]
  canonicalProjectOrderActive?: boolean
  projectHostSetupCompatibility: ProjectHostSetupProjection & DeferredCatalogIcons
  hostId: ReturnType<typeof getRuntimeTargetHostId>
  /** This store's repo rows when the request went out; a registration added since is not its to drop. */
  reposAtRequest: readonly Repo[]
  sourceWrites?: ReturnType<AppState['githubSourceCollections']['catalogSnapshot']>
  sourceOwner?: AppState['githubSourceCollections']
}

export async function fetchRepoCatalogForTarget(
  target: RuntimeClientTarget,
  reposAtRequest: readonly Repo[],
  sourceOwner?: AppState['githubSourceCollections'],
  params?: { deferInlineIcons: true }
): Promise<FetchedRepoCatalog> {
  const sourceWrites = sourceOwner?.catalogSnapshot()
  const repoList =
    target.kind === 'local'
      ? {
          repos: await window.api.repos.list(),
          deferredIcons: undefined,
          canonicalProjectOrder: undefined,
          canonicalProjectOrderActive: undefined
        }
      : callRuntimeRpc<Extract<RpcResultByMethod['repo.list'], { repos: unknown }>>(
          target,
          'repo.list',
          params,
          {
            ...CATALOG_READ_TIMEOUTS,
            reuseRecentCompatibilityFailure: true
          }
        )
  const [listing, projects] = await Promise.all([
    repoList,
    fetchProjectHostSetupCompatibility(target, params)
  ])
  const repos = listing.repos.map((row) => adoptFromEndpoint(target, { kind: 'repo', row }))
  return {
    repos,
    ...(Array.isArray(listing.canonicalProjectOrder)
      ? {
          canonicalProjectOrder: listing.canonicalProjectOrder,
          canonicalProjectOrderActive:
            listing.canonicalProjectOrderActive ?? listing.canonicalProjectOrder.length > 0
        }
      : {}),
    deferredIcons: listing.deferredIcons,
    projectHostSetupCompatibility: projects ?? projectHostSetupProjectionFromRepos(repos),
    hostId: getRuntimeTargetHostId(target),
    reposAtRequest,
    sourceOwner,
    sourceWrites
  }
}

export function mergeFetchedRepoCatalog(
  catalog: FetchedRepoCatalog,
  currentRepos: readonly Repo[]
): {
  repos: readonly Repo[]
  projectHostSetupCompatibility: ProjectHostSetupProjection
  hostId: ReturnType<typeof getRuntimeTargetHostId>
} {
  const repos = mergeFetchedReposForHost(
    currentRepos,
    withoutPendingRuntimeRepoRemovals(
      catalog.repos.map((repo) => catalog.sourceOwner?.adopt(repo, catalog.sourceWrites) ?? repo),
      catalog.hostId
    ),
    catalog.hostId,
    catalog.reposAtRequest
  )
  return {
    repos,
    projectHostSetupCompatibility: catalog.projectHostSetupCompatibility,
    hostId: catalog.hostId
  }
}

export function reconcileSupersededSshRepos(
  repos: readonly Repo[],
  state: Pick<AppState, 'pendingSshRepoReadoptions' | 'serverByUnmovedSshHost'>
): SshRepoReconciliation {
  return reconcileReadoptedSshRepoRows(
    withoutSshReposOnServer(repos, state),
    state.pendingSshRepoReadoptions
  )
}

export function filterSetupsForPrunedRepoRows(
  setups: readonly ProjectHostSetup[],
  mergedRepos: readonly Repo[],
  reconciledRepos: readonly Repo[]
): readonly ProjectHostSetup[] {
  const survivingOwners = new Set(
    reconciledRepos.map((repo) => `${getRepoExecutionHostId(repo)}:${repo.id}`)
  )
  const prunedOwners = new Set(
    mergedRepos
      .filter((repo) => !survivingOwners.has(`${getRepoExecutionHostId(repo)}:${repo.id}`))
      .map((repo) => `${getRepoExecutionHostId(repo)}:${repo.id}`)
  )
  // Compat merge receives this as previous; unconditional copying defeats the identity it tries to retain.
  if (prunedOwners.size === 0) {
    return setups
  }
  const filtered = setups.filter(
    (setup) => !setup.repoId || !prunedOwners.has(`${setup.hostId}:${setup.repoId}`)
  )
  return filtered.length === setups.length ? setups : filtered
}

export function reconcileReadoptedSshWorktreeState(
  state: Pick<AppState, 'worktreesByRepo' | 'detectedWorktreesByRepo' | 'sortEpoch'>,
  readoptions: readonly SshRepoReadoption[],
  remainingReadoptions: readonly SshRepoReadoption[] = readoptions
): Pick<AppState, 'worktreesByRepo' | 'detectedWorktreesByRepo' | 'sortEpoch'> {
  continueReadoptedLaunchDrafts(readoptions)
  setPendingLaunchReadoptions(remainingReadoptions)
  const worktreesByRepo = reconcileReadoptedSshWorktreesByRepo(state.worktreesByRepo, readoptions)
  const detectedRows = Object.fromEntries(
    Object.entries(state.detectedWorktreesByRepo).map(([repoId, result]) => [
      repoId,
      result.worktrees
    ])
  )
  const reconciledDetectedRows = reconcileReadoptedSshWorktreesByRepo(detectedRows, readoptions)
  const detectedWorktreesByRepo =
    reconciledDetectedRows === detectedRows
      ? state.detectedWorktreesByRepo
      : Object.fromEntries(
          Object.entries(state.detectedWorktreesByRepo).map(([repoId, result]) => [
            repoId,
            { ...result, worktrees: reconciledDetectedRows[repoId] }
          ])
        )
  return {
    worktreesByRepo,
    detectedWorktreesByRepo,
    sortEpoch: worktreesByRepo === state.worktreesByRepo ? state.sortEpoch : state.sortEpoch + 1
  }
}

/** The worktree rows a fetched catalog leaves: re-adopted SSH rows moved, dropped repos' rows gone. */
export function reconcileFetchedCatalogWorktreeState(
  state: Pick<
    AppState,
    | 'repos'
    | 'pendingSshRepoReadoptions'
    | 'worktreesByRepo'
    | 'detectedWorktreesByRepo'
    | 'sortEpoch'
    | 'contestedPrimaryHostBySessionKey'
  >,
  catalog: Pick<FetchedRepoCatalog, 'reposAtRequest'>,
  nextRepos: readonly Repo[],
  remainingReadoptions: readonly SshRepoReadoption[]
): Pick<
  AppState,
  'worktreesByRepo' | 'detectedWorktreesByRepo' | 'sortEpoch' | 'contestedPrimaryHostBySessionKey'
> {
  const readopted = reconcileReadoptedSshWorktreeState(
    state,
    state.pendingSshRepoReadoptions,
    remainingReadoptions
  )
  // Why: a catalog requested before an add may omit it; that add's rows are not this answer's to drop.
  const requested = new Set(catalog.reposAtRequest.map(getRepoHostIdentity))
  const previous = state.repos.filter((repo) => requested.has(getRepoHostIdentity(repo)))
  const { contestedPrimaryHostBySessionKey } = state
  return dropWorktreeRowsOfDroppedRepos(
    { ...readopted, contestedPrimaryHostBySessionKey },
    previous,
    nextRepos
  )
}

export function filterTrustedOrcaHooksToValidRepos(
  trust: AppState['trustedOrcaHooks'],
  validRepoIds: Set<string>
): AppState['trustedOrcaHooks'] {
  const next: AppState['trustedOrcaHooks'] = {}
  for (const [repoId, entry] of Object.entries(trust)) {
    if (validRepoIds.has(repoId) || isProjectGroupHookTrustKey(repoId)) {
      next[repoId] = entry
    }
  }
  return next
}
