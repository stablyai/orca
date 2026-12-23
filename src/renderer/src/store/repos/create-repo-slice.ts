import type { StateCreator } from 'zustand'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { AppState } from '../types'
import { ERROR_TOAST_DURATION, type RepoSlice } from './repo-state'
import { createRepoCatalogActions } from './repo-catalog-actions'
import { createRuntimeRepoCatalogActions } from './runtime-repo-catalog-actions'
import { createAllHostRepoCatalogActions } from './all-host-repo-catalog-actions'
import { createProjectGroupCatalogActions } from '../project-groups/project-group-catalog-actions'
import { createFolderWorkspaceCatalogActions } from '../folder-workspaces/folder-workspace-catalog-actions'
import { createFolderPathStatusActions } from '../folder-workspaces/folder-path-status-actions'
import { createNestedRepositoryActions } from '../project-groups/nested-repository-operations'
import { createProjectGroupBatchUpdateAction } from '../project-groups/project-group-batch-update'
import { runEnclosingWorktreeRemoval } from '../workspaces/selection/active-worktree-deselection-intent'
import { createLazyActionGroup } from '../slices/worktrees/lazy-core-slice-actions'
import { createRepoOrderingActions } from './repo-ordering'
import { fetchWslMovedProjects } from './wsl-moved-projects'
import { seedReposFromHostCatalogSnapshots } from './host-repo-catalog-seed'

export const createRepoSlice: StateCreator<AppState, [], [], RepoSlice> = (set, get) => {
  const repoCatalogActions = createRepoCatalogActions(set, get)
  const runtimeRepoCatalogActions = createRuntimeRepoCatalogActions(set, get)
  const allHostRepoCatalogActions = createAllHostRepoCatalogActions(set, get)
  const projectGroupCatalogActions = createProjectGroupCatalogActions(set, get)
  const folderWorkspaceCatalogActions = createFolderWorkspaceCatalogActions(set, get)
  const folderPathStatusActions = createFolderPathStatusActions(set, get)
  const nestedRepositoryOperations = createNestedRepositoryActions(set, get)
  // Already-async add/setup/update/group actions load on first call, off the renderer boot graph.
  const deferred = createLazyActionGroup(() =>
    import('./repo-deferred-actions').then(({ createDeferredRepoActions }) =>
      createDeferredRepoActions(set, get)
    )
  )
  const removeProjectBody = deferred((actions) => actions.removeProject)
  const folderWorkspaceMutations = createLazyFolderWorkspaceMutations(set, get)
  const repoOrdering = createRepoOrderingActions(set, get)
  return {
    repos: [],
    projects: [],
    projectHostSetups: [],
    projectGroups: [],
    folderWorkspaces: [],
    repoCatalogByHost: {},
    folderWorkspaceCatalogByHost: {},
    wslMovedProjects: [],
    fetchWslMovedProjects: () => fetchWslMovedProjects(set, get),
    seedReposFromHostCatalogSnapshots: () => seedReposFromHostCatalogSnapshots(set, get),
    folderWorkspacePathStatuses: {},
    floatingWorkspacePath: null,
    setFloatingWorkspacePath: (path) =>
      set((s) => (s.floatingWorkspacePath === path ? s : { floatingWorkspacePath: path })),
    projectAccountPinSaves: {},
    setProjectAccountPinSave: (key, save) =>
      set((s) => {
        if ((s.projectAccountPinSaves[key] ?? null) === save) {
          return s
        }
        const { [key]: _previous, ...rest } = s.projectAccountPinSaves
        return { projectAccountPinSaves: save ? { ...rest, [key]: save } : rest }
      }),
    activeRepoId: null,
    reposFetchGeneration: 0,
    pendingSshRepoReadoptions: [],
    recordSshRepoReadoptions: repoCatalogActions.recordSshRepoReadoptions,
    fetchRepos: repoCatalogActions.fetchRepos,
    fetchRuntimeEnvironmentRepos: runtimeRepoCatalogActions.fetchRuntimeEnvironmentRepos,
    fetchReposForAllHosts: allHostRepoCatalogActions.fetchReposForAllHosts,
    awaitLocalRepoCatalogSettlement: repoCatalogActions.awaitLocalRepoCatalogSettlement,
    fetchProjectGroups: projectGroupCatalogActions.fetchProjectGroups,
    fetchProjectGroupsForAllHosts: projectGroupCatalogActions.fetchProjectGroupsForAllHosts,
    fetchFolderWorkspaces: folderWorkspaceCatalogActions.fetchFolderWorkspaces,
    fetchFolderWorkspacesForAllHosts:
      folderWorkspaceCatalogActions.fetchFolderWorkspacesForAllHosts,
    getFolderWorkspacePathStatusCacheKey:
      folderPathStatusActions.getFolderWorkspacePathStatusCacheKey,
    getFreshFolderWorkspacePathStatus: folderPathStatusActions.getFreshFolderWorkspacePathStatus,
    fetchFolderWorkspacePathStatus: folderPathStatusActions.fetchFolderWorkspacePathStatus,
    scanNestedRepos: nestedRepositoryOperations.scanNestedRepos,
    cancelNestedRepoScan: nestedRepositoryOperations.cancelNestedRepoScan,
    importNestedRepos: nestedRepositoryOperations.importNestedRepos,
    createProjectGroup: deferred((actions) => actions.createProjectGroup),
    ...folderWorkspaceMutations,
    // Stays eager: a plain delegate to the eager batch update.
    updateProjectGroup: (groupId, updates, options) =>
      get().updateProjectGroups([{ groupId, updates, hostId: options?.hostId }]),
    updateProjectGroups: createProjectGroupBatchUpdateAction(set, get),
    deleteProjectGroup: deferred((actions) => actions.deleteProjectGroup),
    deleteProjectGroupWithContainedProjects: deferred(
      (actions) => actions.deleteProjectGroupWithContainedProjects
    ),
    moveProjectToGroup: deferred((actions) => actions.moveProjectToGroup),
    addRepoPath: deferred((actions) => actions.addRepoPath),
    setupProjectExistingFolder: deferred((actions) => actions.setupProjectExistingFolder),
    createProjectHostSetup: deferred((actions) => actions.createProjectHostSetup),
    updateProjectHostSetup: deferred((actions) => actions.updateProjectHostSetup),
    deleteProjectHostSetup: deferred((actions) => actions.deleteProjectHostSetup),
    setupProjectClone: deferred((actions) => actions.setupProjectClone),
    addRepo: deferred((actions) => actions.addRepo),
    addNonGitFolder: deferred((actions) => actions.addNonGitFolder),
    // The enclosing-removal scope opens at call time; the body (which never rejects) loads on first use.
    removeProject: (projectId, options) =>
      runEnclosingWorktreeRemoval(
        options.automaticCleanup ? null : { hostId: options.hostId, repoId: projectId },
        () =>
          removeProjectBody(projectId, options).catch((error: unknown) => {
            console.error('Failed to remove repo:', error)
            if (options.errorFeedback === 'toast') {
              toast.error(
                translate(
                  'auto.store.slices.repos.removeProjectFailed',
                  'Failed to remove project'
                ),
                {
                  description: readIpcErrorMessage(error) ?? String(error),
                  duration: ERROR_TOAST_DURATION
                }
              )
            }
          })
      ),
    updateProject: deferred((actions) => actions.updateProject),
    updateRepo: deferred(
      (actions) => actions.updateRepo,
      (error) => {
        console.error('Failed to update repo:', error)
        return false
      }
    ),
    setActiveRepo: repoOrdering.setActiveRepo,
    reorderRepos: repoOrdering.reorderRepos
  }
}

/** Folder create/update/delete load on first call. Update and delete snapshot the store at call
 *  time, and resolve false if their chunk fails to load: callers fire them with `void`. */
function createLazyFolderWorkspaceMutations(
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): Pick<RepoSlice, 'createFolderWorkspace' | 'updateFolderWorkspace' | 'deleteFolderWorkspace'> {
  const deferred = createLazyActionGroup(() =>
    import('../folder-workspaces/folder-workspace-mutations').then(
      ({ createFolderWorkspaceMutationActions }) => createFolderWorkspaceMutationActions(set, get)
    )
  )
  const notChanged = (action: string) => (error: unknown) => {
    console.error(`Failed to ${action} folder workspace:`, error)
    return false
  }
  const update = deferred((actions) => actions.updateFolderWorkspace, notChanged('update'))
  const remove = deferred((actions) => actions.deleteFolderWorkspace, notChanged('delete'))
  return {
    createFolderWorkspace: deferred((actions) => actions.createFolderWorkspace),
    updateFolderWorkspace: (...args) => update(get(), ...args),
    deleteFolderWorkspace: (...args) => remove(get(), ...args)
  }
}
