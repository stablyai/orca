import type { PreloadApi } from '../../../../../preload/api-types'
import { legacyBaseRefSearchResult } from '../../../../../shared/worktree/base-refs/base-ref-search-result'
import type { CloneTargetCheck } from '../../../../../shared/git/clone/clone-target-check'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { ProjectOrderFileState } from '#shared/project-order-file/canonical-project-order'
import { getRuntimeDefaultCreateProjectParent } from '@/components/sidebar/project-admission/create/runtime-create-project-parent'
import {
  callRuntimeResult,
  callRuntimeResultWithOwner,
  withRuntimeRepoMutationOwner,
  withRuntimeRepoOwner
} from '../../runtime/client/web-runtime-calls'
import {
  invalidateRuntimeWorktreeCaches,
  requireActiveEnvironment
} from '../../runtime/client/web-runtime-session'
import { noopUnsubscribe } from '../web-storage'

export function createReposApi(): NonNullable<Partial<PreloadApi>['repos']> {
  const projectOrderListeners = new Set<(state: ProjectOrderFileState) => void>()
  let projectOrderRevision = 0

  return {
    list: async () => {
      const owned = await callRuntimeResultWithOwner<{
        repos: Repo[]
        canonicalProjectOrder?: string[]
        canonicalProjectOrderActive?: boolean
      }>('repo.list')
      if (Array.isArray(owned.result.canonicalProjectOrder)) {
        projectOrderRevision += 1
        const projects = owned.result.canonicalProjectOrder
        const active = owned.result.canonicalProjectOrderActive ?? projects.length > 0
        const nextState: ProjectOrderFileState = {
          status: active ? 'ok' : 'missing',
          exists: active,
          projects,
          revision: projectOrderRevision
        }
        for (const listener of projectOrderListeners) {
          listener(nextState)
        }
      }
      return owned.result.repos.map((repo) => withRuntimeRepoOwner(repo, owned.hostId))
    },
    // A WSL move is a desktop's own; a paired web client never holds the retained local rows.
    listWslMoved: async () => [],
    // WSL hosts are a desktop's own; a paired web client lists its one runtime live.
    listHostCatalogSnapshots: async () => ({}),
    add: async ({ path, kind, displayName }) => {
      invalidateRuntimeWorktreeCaches()
      const owned = await callRuntimeResultWithOwner<{ repo: Repo } | { error: string }>(
        'repo.add',
        { path, kind, displayName }
      )
      return withRuntimeRepoMutationOwner(owned.result, owned.hostId)
    },
    // Why: host-scoped forget targets a desktop-owned SSH host; a paired web client has one runtime and no ghost-host state.
    removeForHost: () => {
      throw new Error('Forgetting a host is unavailable in paired web clients.')
    },
    reorder: async ({ orderedIds }) => callRuntimeResult('repo.reorder', { orderedIds }),
    // Why: this persists desktop-owned local/SSH rows; paired web clients own one runtime and use repo.reorder directly.
    reorderForHost: async () => {
      throw new Error('Host-scoped project reordering is unavailable in paired web clients.')
    },
    update: async ({ repoId, updates }) => {
      const owned = await callRuntimeResultWithOwner<{ repo: Repo }>('repo.update', {
        repo: repoId,
        updates
      })
      return withRuntimeRepoOwner(owned.result.repo, owned.hostId)
    },
    pickFolder: () => Promise.resolve(null),
    pickFolders: () => Promise.resolve([]),
    pickDirectory: () => Promise.resolve(null),
    clone: async ({ url, destination, folderName, displayName }) => {
      invalidateRuntimeWorktreeCaches()
      const owned = await callRuntimeResultWithOwner<{ repo: Repo }>(
        'repo.clone',
        { url, destination, folderName, displayName },
        10 * 60_000
      )
      return withRuntimeRepoOwner(owned.result.repo, owned.hostId)
    },
    checkCloneTarget: async (args) =>
      (await callRuntimeResult<{ target: CloneTargetCheck }>('repo.checkCloneTarget', args)).target,
    cloneAbort: () => Promise.resolve(),
    create: async ({ parentPath, name, kind }) => {
      invalidateRuntimeWorktreeCaches()
      const owned = await callRuntimeResultWithOwner<{ repo: Repo } | { error: string }>(
        'repo.create',
        { parentPath, name, kind }
      )
      return withRuntimeRepoMutationOwner(owned.result, owned.hostId)
    },
    isGitAvailable: async () =>
      (await callRuntimeResult<{ available: boolean }>('repo.gitAvailable')).available,
    getDefaultCreateProjectParent: async () =>
      getRuntimeDefaultCreateProjectParent(requireActiveEnvironment().id, 15_000),
    onCloneProgress: () => noopUnsubscribe,
    getBaseRefDefault: async ({ repoId, wakeWslDistro }) =>
      callRuntimeResult('repo.baseRefDefault', {
        repo: repoId,
        ...(wakeWslDistro ? { wakeWslDistro: true } : {})
      }),
    searchBaseRefs: async ({ repoId, query, limit }) =>
      (
        await callRuntimeResult<{ refs: string[] }>('repo.searchRefs', {
          repo: repoId,
          query,
          limit
        })
      ).refs,
    searchBaseRefDetails: async ({ repoId, query, limit }) => {
      const result = await callRuntimeResult<{
        refs: string[]
        refDetails?: { refName: string; localBranchName: string }[]
      }>('repo.searchRefs', {
        repo: repoId,
        query,
        limit
      })
      return result.refDetails ?? result.refs.map(legacyBaseRefSearchResult)
    },
    onChanged: () => noopUnsubscribe,
    onProjectOrderFileChanged: (callback) => {
      projectOrderListeners.add(callback)
      return () => {
        projectOrderListeners.delete(callback)
      }
    }
  }
}
