import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { RepoSlice } from './repo-state'
import { createRepoCatalogActions } from './repo-catalog-actions'
import { createRuntimeRepoCatalogActions } from './runtime-repo-catalog-actions'
import { createAllHostRepoCatalogActions } from './all-host-repo-catalog-actions'
import { createProjectGroupCatalogActions } from '../project-groups/project-group-catalog-actions'
import { createCollectionCatalogActions } from '../collections/collection-catalog-actions'
import { createFolderWorkspaceCatalogActions } from '../folder-workspaces/folder-workspace-catalog-actions'
import { createFolderPathStatusActions } from '../folder-workspaces/folder-path-status-actions'
import { createNestedRepositoryActions } from '../project-groups/nested-repository-operations'
import { createProjectGroupMutationActions } from '../project-groups/project-group-mutations'
import { createCollectionMutationActions } from '../collections/collection-mutations'
import { createProjectGroupBatchUpdateAction } from '../project-groups/project-group-batch-update'
import { createFolderWorkspaceMutationActions } from '../folder-workspaces/folder-workspace-mutations'
import { createRepoAddActions } from './repo-add-actions'
import { createProjectHostSetupActions } from '../projects/project-host-setup-actions'
import { createRepoRemovalActions } from './repo-removal'
import { createProjectUpdateActions } from '../projects/project-update'
import { createRepoUpdateActions } from './repo-update'
import { createRepoOrderingActions } from './repo-ordering'
import { fetchWslMovedProjects } from './wsl-moved-projects'
import { seedReposFromHostCatalogSnapshots } from './host-repo-catalog-seed'

export const createRepoSlice: StateCreator<AppState, [], [], RepoSlice> = (set, get) => {
  const repoCatalogActions = createRepoCatalogActions(set, get)
  const runtimeRepoCatalogActions = createRuntimeRepoCatalogActions(set, get)
  const allHostRepoCatalogActions = createAllHostRepoCatalogActions(set, get)
  const projectGroupCatalogActions = createProjectGroupCatalogActions(set, get)
  const collectionCatalogActions = createCollectionCatalogActions(set, get)
  const folderWorkspaceCatalogActions = createFolderWorkspaceCatalogActions(set, get)
  const folderPathStatusActions = createFolderPathStatusActions(set, get)
  const nestedRepositoryOperations = createNestedRepositoryActions(set, get)
  const projectGroupMutations = createProjectGroupMutationActions(set, get)
  const collectionMutations = createCollectionMutationActions(set, get)
  const folderWorkspaceMutations = createFolderWorkspaceMutationActions(set, get)
  const repoAddActions = createRepoAddActions(set, get)
  const projectHostSetupActions = createProjectHostSetupActions(set, get)
  const repoRemoval = createRepoRemovalActions(set, get)
  const projectUpdate = createProjectUpdateActions(set, get)
  const repoUpdate = createRepoUpdateActions(set, get)
  const repoOrdering = createRepoOrderingActions(set, get)
  return {
    repos: [],
    projects: [],
    projectHostSetups: [],
    projectGroups: [],
    collections: [],
    collectionsHostId: null,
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
    fetchCollections: collectionCatalogActions.fetchCollections,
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
    createProjectGroup: projectGroupMutations.createProjectGroup,
    createCollection: collectionMutations.createCollection,
    updateCollection: collectionMutations.updateCollection,
    deleteCollection: collectionMutations.deleteCollection,
    createFolderWorkspace: folderWorkspaceMutations.createFolderWorkspace,
    updateFolderWorkspace: folderWorkspaceMutations.updateFolderWorkspace,
    deleteFolderWorkspace: folderWorkspaceMutations.deleteFolderWorkspace,
    updateProjectGroup: projectGroupMutations.updateProjectGroup,
    updateProjectGroups: createProjectGroupBatchUpdateAction(set, get),
    deleteProjectGroup: projectGroupMutations.deleteProjectGroup,
    deleteProjectGroupWithContainedProjects:
      projectGroupMutations.deleteProjectGroupWithContainedProjects,
    moveProjectToGroup: projectGroupMutations.moveProjectToGroup,
    addRepoPath: repoAddActions.addRepoPath,
    setupProjectExistingFolder: projectHostSetupActions.setupProjectExistingFolder,
    createProjectHostSetup: projectHostSetupActions.createProjectHostSetup,
    updateProjectHostSetup: projectHostSetupActions.updateProjectHostSetup,
    deleteProjectHostSetup: projectHostSetupActions.deleteProjectHostSetup,
    setupProjectClone: projectHostSetupActions.setupProjectClone,
    addRepo: repoAddActions.addRepo,
    addNonGitFolder: repoAddActions.addNonGitFolder,
    removeProject: repoRemoval.removeProject,
    updateProject: projectUpdate.updateProject,
    updateRepo: repoUpdate.updateRepo,
    setActiveRepo: repoOrdering.setActiveRepo,
    reorderRepos: repoOrdering.reorderRepos
  }
}
