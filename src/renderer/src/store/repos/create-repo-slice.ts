import type { StateCreator } from 'zustand'
import type { AppState, AppStoreGet, AppStoreSet } from '../types'
import type { RepoSlice } from './repo-state'
import * as loadFailures from './repo-action-load-failures'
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
import { folderWorkspaceOwnerTarget } from '../folder-workspaces/folder-workspace-routing'
import { fetchWslMovedProjects } from './wsl-moved-projects-fetch'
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
  const deferred = createLazyActionGroup(
    () =>
      import('./repo-deferred-actions').then(({ createDeferredRepoActions }) =>
        createDeferredRepoActions(set, get)
      ),
    'repo-deferred-actions'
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
    fetchWslMovedProjects: (options) => fetchWslMovedProjects(set, get, options),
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
    serverByUnmovedSshHost: {},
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
    createProjectGroup: deferred(
      (actions) => actions.createProjectGroup,
      loadFailures.projectGroupNotCreated
    ),
    ...folderWorkspaceMutations,
    // Stays eager: a plain delegate to the eager batch update.
    updateProjectGroup: (groupId, updates, options) =>
      get().updateProjectGroups([{ groupId, updates, hostId: options?.hostId }]),
    updateProjectGroups: createProjectGroupBatchUpdateAction(set, get),
    deleteProjectGroup: deferred(
      (actions) => actions.deleteProjectGroup,
      loadFailures.projectGroupNotDeleted
    ),
    deleteProjectGroupWithContainedProjects: deferred(
      (actions) => actions.deleteProjectGroupWithContainedProjects,
      loadFailures.projectGroupAndProjectsNotDeleted
    ),
    moveProjectToGroup: deferred(
      (actions) => actions.moveProjectToGroup,
      loadFailures.projectNotMoved
    ),
    addRepoPath: deferred((actions) => actions.addRepoPath, loadFailures.projectNotAdded),
    setupProjectExistingFolder: deferred(
      (actions) => actions.setupProjectExistingFolder,
      loadFailures.projectNotAdded
    ),
    createProjectHostSetup: deferred(
      (actions) => actions.createProjectHostSetup,
      loadFailures.projectNotAdded
    ),
    updateProjectHostSetup: deferred(
      (actions) => actions.updateProjectHostSetup,
      loadFailures.hostSetupNotUpdated
    ),
    deleteProjectHostSetup: deferred(
      (actions) => actions.deleteProjectHostSetup,
      loadFailures.hostSetupNotDeleted
    ),
    setupProjectClone: deferred(
      (actions) => actions.setupProjectClone,
      loadFailures.projectNotAdded
    ),
    addRepo: deferred((actions) => actions.addRepo, loadFailures.projectNotAdded),
    addNonGitFolder: deferred((actions) => actions.addNonGitFolder, loadFailures.folderNotAdded),
    // The enclosing-removal scope opens at call time; the body (which never rejects) loads on first use.
    removeProject: (projectId, options) =>
      runEnclosingWorktreeRemoval(
        options.automaticCleanup ? null : { hostId: options.hostId, repoId: projectId },
        () =>
          removeProjectBody(projectId, options).catch((error: unknown) => {
            console.error('Failed to remove repo:', error)
            if (options.errorFeedback === 'toast') {
              loadFailures.toastProjectRemovalFailure()
            }
          })
      ),
    updateProject: deferred((actions) => actions.updateProject, loadFailures.projectNotUpdated),
    updateRepo: deferred((actions) => actions.updateRepo, loadFailures.repoNotUpdated),
    setActiveRepo: repoOrdering.setActiveRepo,
    reorderRepos: repoOrdering.reorderRepos
  }
}

/** Folder create/update/delete load on first call. Update and delete snapshot the store at call
 *  time, and resolve false if their chunk fails to load: callers fire them with `void`. */
function createLazyFolderWorkspaceMutations(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<RepoSlice, 'createFolderWorkspace' | 'updateFolderWorkspace' | 'deleteFolderWorkspace'> {
  const deferred = createLazyActionGroup(
    () =>
      import('../folder-workspaces/folder-workspace-mutations').then(
        ({ createFolderWorkspaceMutationActions }) => createFolderWorkspaceMutationActions(set, get)
      ),
    'folder-workspace-mutations'
  )
  const notChanged = (action: string) => (error: unknown) => {
    console.error(`Failed to ${action} folder workspace:`, error)
    return false
  }
  const update = deferred(
    (actions) => actions.updateFolderWorkspace,
    (error, [callState, folderWorkspaceId, , options]) => {
      // Callers flip the row before saving; re-read the owner's rows so it shows the saved value.
      const owner = folderWorkspaceOwnerTarget(
        callState,
        folderWorkspaceId,
        options?.executionHostId
      )
      if (owner) {
        void get().fetchFolderWorkspaces({
          runtimeEnvironmentId: owner.kind === 'environment' ? owner.environmentId : null
        })
      }
      return notChanged('update')(error)
    }
  )
  const remove = deferred((actions) => actions.deleteFolderWorkspace, notChanged('delete'))
  return {
    createFolderWorkspace: deferred((actions) => actions.createFolderWorkspace),
    updateFolderWorkspace: (...args) => update(get(), ...args),
    deleteFolderWorkspace: (...args) => remove(get(), ...args)
  }
}
