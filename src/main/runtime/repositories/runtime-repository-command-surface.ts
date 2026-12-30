import type {
  GitHubRepositoryQueryCommandName,
  HostedReviewCommandName,
  RuntimeGitHubRepositoryQuerySurface,
  RuntimeHostedReviewSurface,
  RuntimeRepositoryHooksSurface,
  RuntimeRepositoryIssueCommandSurface
} from './lazy-runtime-repository-review-commands'
import type { RuntimeNestedRepoImport } from './runtime-nested-repo-import'
import type { RuntimeProjectGroupController } from './runtime-project-group-controller'
import type { RuntimeProjectHostSetupController } from './runtime-project-host-setup-controller'
import type { RuntimeRepositoryCommands } from './runtime-repository-commands'
import type { RuntimeReviewCommands } from './runtime-review-commands'
import type { RuntimeRepositoryCloneController } from './runtime-repository-clone-controller'
import type { RuntimeRepositoryRefQueries } from './runtime-repository-ref-queries'
import type { RuntimeRepositoryRegistrationController } from './runtime-repository-registration-controller'
import type { RuntimeRepositorySettingsController } from './runtime-repository-settings-controller'
import type { RuntimeRepositorySparsePresets } from './runtime-repository-sparse-presets'
import type { RuntimeServerEnvironmentCommands } from '../files/server-browse/runtime-server-environment-commands'

export type RuntimeRepositoryCommandSurface = {
  listProjects: RuntimeProjectHostSetupController['listProjects']
  updateProject: RuntimeProjectHostSetupController['updateProject']
  listVisibleProjectHostSetups: RuntimeProjectHostSetupController['listVisibleSetups']
  createProjectHostSetup: RuntimeProjectHostSetupController['createSetup']
  setupProjectExistingFolder: RuntimeProjectHostSetupController['setupExistingFolder']
  setupProjectClone: RuntimeProjectHostSetupController['setupClone']
  addSshRepo: RuntimeProjectHostSetupController['addSshRepo']
  updateProjectHostSetup: RuntimeProjectHostSetupController['updateSetup']
  deleteProjectHostSetup: RuntimeProjectHostSetupController['deleteSetup']
  listProjectGroups: RuntimeProjectGroupController['listGroups']
  listFolderWorkspaces: RuntimeProjectGroupController['listFolderWorkspaces']
  listVisibleProjectGroups: RuntimeProjectGroupController['listVisibleGroups']
  listVisibleFolderWorkspaces: RuntimeProjectGroupController['listVisibleFolderWorkspaces']
  getVisibleFolderWorkspace: RuntimeProjectGroupController['getVisibleFolderWorkspace']
  checkProjectGroupHooks: RuntimeProjectGroupController['checkGroupHooks']
  createProjectGroup: RuntimeProjectGroupController['createGroup']
  updateProjectGroup: RuntimeProjectGroupController['updateGroup']
  updateProjectGroups: RuntimeProjectGroupController['updateGroups']
  deleteProjectGroup: RuntimeProjectGroupController['deleteGroup']
  moveProjectToGroup: RuntimeProjectGroupController['moveProject']
  createFolderWorkspace: RuntimeProjectGroupController['createFolderWorkspace']
  getFolderWorkspacePathStatus: RuntimeProjectGroupController['getFolderPathStatus']
  updateFolderWorkspace: RuntimeProjectGroupController['updateFolderWorkspace']
  deleteFolderWorkspace: RuntimeProjectGroupController['deleteFolderWorkspace']
  scanNestedRepos: RuntimeNestedRepoImport['scan']
  findExistingProjectCheckouts: RuntimeNestedRepoImport['findExistingCheckouts']
  importNestedRepos: RuntimeNestedRepoImport['import']
  browseServerDir: RuntimeServerEnvironmentCommands['browseDirectory']
  isGitAvailable: RuntimeServerEnvironmentCommands['isGitAvailable']
  listSparsePresets: RuntimeRepositorySparsePresets['list']
  saveSparsePreset: RuntimeRepositorySparsePresets['save']
  removeSparsePreset: RuntimeRepositorySparsePresets['remove']
  addRepo: RuntimeRepositoryCommands['addRepo']
  createRepo: RuntimeRepositoryCommands['createRepo']
  getDefaultCreateProjectParent: RuntimeRepositoryRegistrationController['defaultCreateParent']
  findGitRepoRoot: RuntimeRepositoryRegistrationController['findGitRepoRoot']
  cloneRepo: RuntimeRepositoryCommands['cloneRepo']
  cloneRepoForDevice: RuntimeRepositoryCommands['cloneRepoForDevice']
  cancelRepoCloneForDevice: RuntimeRepositoryCloneController['cancelForDevice']
  cancelRepoCloneForDeviceWithOutcome: RuntimeRepositoryCloneController['cancelForDeviceWithOutcome']
  checkCloneTarget: RuntimeRepositoryCloneController['checkTarget']
  showRepo: RuntimeRepositorySettingsController['show']
  setRepoBaseRef: RuntimeRepositorySettingsController['setBaseRef']
  updateRepo: RuntimeRepositorySettingsController['update']
  setRepoHidden: RuntimeRepositorySettingsController['setHidden']
  removeProject: RuntimeRepositorySettingsController['remove']
  reorderRepos: RuntimeRepositorySettingsController['reorder']
  getRepoBaseRefDefault: RuntimeRepositoryRefQueries['getDefault']
  getRepoHooks: RuntimeRepositoryHooksSurface['getRepoHooks']
  checkRepoHooks: RuntimeRepositoryHooksSurface['checkRepoHooks']
  inspectRepoSetupScriptImports: RuntimeRepositoryHooksSurface['inspectRepoSetupScriptImports']
  readRepoIssueCommand: RuntimeRepositoryIssueCommandSurface['read']
  writeRepoIssueCommand: RuntimeRepositoryIssueCommandSurface['write']
} & Pick<RuntimeHostedReviewSurface, HostedReviewCommandName> &
  Pick<RuntimeGitHubRepositoryQuerySurface, GitHubRepositoryQueryCommandName>

type RuntimeRepositoryCommandOwners = {
  repositories: RuntimeRepositoryCommands
  projectGroups: RuntimeProjectGroupController
  reviews: Pick<RuntimeReviewCommands, 'hostedReviews' | 'gitHubRepositoryQueries'>
  repositoryHooks: RuntimeRepositoryHooksSurface
  repositoryIssueCommand: RuntimeRepositoryIssueCommandSurface
}

export function installRuntimeRepositoryCommandSurface(
  target: RuntimeRepositoryCommandSurface,
  owners: RuntimeRepositoryCommandOwners
): void {
  const { repositories } = owners
  const host = repositories.hostSetups
  const groups = owners.projectGroups
  const nested = repositories.nestedImport
  const server = repositories.serverEnvironment
  const sparse = repositories.sparsePresets
  const registrations = repositories.registrations
  const clones = repositories.clones
  const settings = repositories.settings
  const refs = repositories.refQueries
  const reviews = owners.reviews.hostedReviews
  const queries = owners.reviews.gitHubRepositoryQueries
  const hooks = owners.repositoryHooks
  const issueCommand = owners.repositoryIssueCommand
  Object.assign(target, {
    listProjects: host.listProjects.bind(host),
    updateProject: host.updateProject.bind(host),
    listVisibleProjectHostSetups: host.listVisibleSetups.bind(host),
    createProjectHostSetup: host.createSetup.bind(host),
    setupProjectExistingFolder: host.setupExistingFolder.bind(host),
    setupProjectClone: host.setupClone.bind(host),
    addSshRepo: host.addSshRepo.bind(host),
    updateProjectHostSetup: host.updateSetup.bind(host),
    deleteProjectHostSetup: host.deleteSetup.bind(host),
    listProjectGroups: groups.listGroups.bind(groups),
    listFolderWorkspaces: groups.listFolderWorkspaces.bind(groups),
    listVisibleProjectGroups: groups.listVisibleGroups.bind(groups),
    listVisibleFolderWorkspaces: groups.listVisibleFolderWorkspaces.bind(groups),
    getVisibleFolderWorkspace: groups.getVisibleFolderWorkspace.bind(groups),
    checkProjectGroupHooks: groups.checkGroupHooks.bind(groups),
    createProjectGroup: groups.createGroup.bind(groups),
    updateProjectGroup: groups.updateGroup.bind(groups),
    updateProjectGroups: groups.updateGroups.bind(groups),
    deleteProjectGroup: groups.deleteGroup.bind(groups),
    moveProjectToGroup: groups.moveProject.bind(groups),
    createFolderWorkspace: groups.createFolderWorkspace.bind(groups),
    getFolderWorkspacePathStatus: groups.getFolderPathStatus.bind(groups),
    updateFolderWorkspace: groups.updateFolderWorkspace.bind(groups),
    deleteFolderWorkspace: groups.deleteFolderWorkspace.bind(groups),
    scanNestedRepos: nested.scan.bind(nested),
    findExistingProjectCheckouts: nested.findExistingCheckouts.bind(nested),
    importNestedRepos: nested.import.bind(nested),
    browseServerDir: server.browseDirectory.bind(server),
    isGitAvailable: server.isGitAvailable.bind(server),
    listSparsePresets: sparse.list.bind(sparse),
    saveSparsePreset: sparse.save.bind(sparse),
    removeSparsePreset: sparse.remove.bind(sparse),
    addRepo: repositories.addRepo.bind(repositories),
    createRepo: repositories.createRepo.bind(repositories),
    getDefaultCreateProjectParent: registrations.defaultCreateParent.bind(registrations),
    findGitRepoRoot: registrations.findGitRepoRoot.bind(registrations),
    cloneRepo: repositories.cloneRepo.bind(repositories),
    cloneRepoForDevice: repositories.cloneRepoForDevice.bind(repositories),
    cancelRepoCloneForDevice: clones.cancelForDevice.bind(clones),
    cancelRepoCloneForDeviceWithOutcome: clones.cancelForDeviceWithOutcome.bind(clones),
    checkCloneTarget: clones.checkTarget.bind(clones),
    showRepo: settings.show.bind(settings),
    setRepoBaseRef: settings.setBaseRef.bind(settings),
    updateRepo: settings.update.bind(settings),
    setRepoHidden: settings.setHidden.bind(settings),
    removeProject: settings.remove.bind(settings),
    reorderRepos: settings.reorder.bind(settings),
    getRepoBaseRefDefault: refs.getDefault.bind(refs),
    getRepoSlug: reviews.getRepoSlug.bind(reviews),
    getRepoUpstream: reviews.getRepoUpstream.bind(reviews),
    getRepoPRForBranch: reviews.getRepoPRForBranch.bind(reviews),
    detectHostedReviewProvider: reviews.detectHostedReviewProvider.bind(reviews),
    getHostedReviewForBranch: reviews.getHostedReviewForBranch.bind(reviews),
    getHostedReviewCreationEligibility: reviews.getHostedReviewCreationEligibility.bind(reviews),
    createHostedReview: reviews.createHostedReview.bind(reviews),
    createStackedHostedReview: reviews.createStackedHostedReview.bind(reviews),
    listRepoWorkItems: queries.listRepoWorkItems.bind(queries),
    listRepoWorkItemsBatch: queries.listRepoWorkItemsBatch.bind(queries),
    listRepoIssues: queries.listRepoIssues.bind(queries),
    getRepoWorkItem: queries.getRepoWorkItem.bind(queries),
    getRepoWorkItemByOwnerRepo: queries.getRepoWorkItemByOwnerRepo.bind(queries),
    getRepoWorkItemDetails: queries.getRepoWorkItemDetails.bind(queries),
    countRepoWorkItems: queries.countRepoWorkItems.bind(queries),
    getRepoIssueSource: queries.getRepoIssueSource.bind(queries),
    listRepoLabels: queries.listRepoLabels.bind(queries),
    listRepoAssignableUsers: queries.listRepoAssignableUsers.bind(queries),
    getGitHubRateLimit: queries.getGitHubRateLimit.bind(queries),
    listGitHubBindableAccounts: queries.listGitHubBindableAccounts.bind(queries),
    validateGitHubAccountBinding: queries.validateGitHubAccountBinding.bind(queries),
    getRepoHooks: hooks.getRepoHooks.bind(hooks),
    checkRepoHooks: hooks.checkRepoHooks.bind(hooks),
    inspectRepoSetupScriptImports: hooks.inspectRepoSetupScriptImports.bind(hooks),
    readRepoIssueCommand: issueCommand.read.bind(issueCommand),
    writeRepoIssueCommand: issueCommand.write.bind(issueCommand)
  } satisfies Partial<RuntimeRepositoryCommandSurface>)
}
