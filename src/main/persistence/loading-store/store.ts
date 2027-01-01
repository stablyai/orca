import { dirname } from 'node:path'
import {
  assertStoreOptions,
  loadStoreProfile,
  type StoreOptions
} from './profile-loading/store-profile-load'
import { createStoreParts, type StoreParts } from './store-parts'
import { StoreRuntimeState, type RunDurableMutationFn } from './store-runtime-state'

export type { StoreOptions } from './profile-loading/store-profile-load'

type Preferences = StoreParts['preferences']
type Projects = StoreParts['projects']
type Repos = StoreParts['repos']
type Metadata = StoreParts['metadata']
type CrossStoreLineage = StoreParts['crossStoreLineage']
type FolderParentLineage = StoreParts['folderParentLineage']
type IdentityAdoption = StoreParts['identityAdoption']
type Sessions = StoreParts['sessions']
type LayoutCommands = StoreParts['layoutCommands']
type Automations = StoreParts['automations']
type Bots = StoreParts['bots']
type RetiredWorktreeNames = StoreParts['retiredWorktreeNames']
type SshTargets = StoreParts['sshTargets']
type SshLeases = StoreParts['sshLeases']
type Scheduling = StoreParts['scheduling']
type FlushBarriers = StoreParts['flushBarriers']
type Writes = StoreParts['writes']
type Storage = StoreParts['storage']

/**
 * The saved profile. `parts` holds one owner per kind of saved data; the methods below only name the
 * calls most callers and the runtime's store contract need.
 */
export class Store {
  readonly parts: StoreParts
  readonly profileBornThisLoad: boolean
  readonly runDurableMutation: RunDurableMutationFn
  private readonly runtime: StoreRuntimeState

  constructor(options: StoreOptions = {}) {
    assertStoreOptions(options)
    const parsedState = options.initialAuthorityState?.takeParsedState?.()
    this.runtime = new StoreRuntimeState(options)
    if (options.serializedState !== undefined) {
      this.runtime.admission.freeze()
    }
    this.parts = createStoreParts(this.runtime)
    this.runDurableMutation = this.parts.writes.runDurableMutation
    const loaded = loadStoreProfile(options, parsedState, this.runtime, this.parts)
    this.profileBornThisLoad = loaded.profileBornThisLoad
  }

  getProfileStorageDirectory(): string {
    return dirname(this.runtime.dataFile)
  }

  isWritesFrozen(): boolean {
    const { quitFlushStarted, writesFrozen } = this.runtime.admission
    return quitFlushStarted || writesFrozen
  }

  readonly getSettings: Preferences['getSettings'] = (...args) =>
    this.parts.preferences.getSettings(...args)
  readonly updateSettings: Preferences['updateSettings'] = (...args) =>
    this.parts.preferences.updateSettings(...args)
  readonly updateSettingsAndFlush: Preferences['updateSettingsAndFlush'] = (...args) =>
    this.parts.preferences.updateSettingsAndFlush(...args)
  readonly onSettingsApplied: Preferences['onSettingsApplied'] = (...args) =>
    this.parts.preferences.onSettingsApplied(...args)
  readonly onSettingsChanged: Preferences['onSettingsChanged'] = (...args) =>
    this.parts.preferences.onSettingsChanged(...args)
  readonly getUI: Preferences['getUI'] = (...args) => this.parts.preferences.getUI(...args)
  readonly getRawUI: Preferences['getRawUI'] = () => this.parts.preferences.getRawUI()
  readonly updateUI: Preferences['updateUI'] = (...args) => this.parts.preferences.updateUI(...args)
  readonly onUIChanged: Preferences['onUIChanged'] = (...args) =>
    this.parts.preferences.onUIChanged(...args)
  readonly getActivityBarPosition: Preferences['getActivityBarPosition'] = () =>
    this.parts.preferences.getActivityBarPosition()
  readonly getReleaseChannelOverride: Preferences['getReleaseChannelOverride'] = () =>
    this.parts.preferences.getReleaseChannelOverride()
  readonly getActivityMarkRecords: Preferences['getActivityMarkRecords'] = (...args) =>
    this.parts.preferences.getActivityMarkRecords(...args)
  readonly recordFeatureInteraction: Preferences['recordFeatureInteraction'] = (...args) =>
    this.parts.preferences.recordFeatureInteraction(...args)
  readonly getGitHubCache: Preferences['getGitHubCache'] = (...args) =>
    this.parts.preferences.getGitHubCache(...args)
  readonly setGitHubCache: Preferences['setGitHubCache'] = (...args) =>
    this.parts.preferences.setGitHubCache(...args)
  readonly onGitHubCacheWritten: Preferences['onGitHubCacheWritten'] = (...args) =>
    this.parts.preferences.onGitHubCacheWritten(...args)

  readonly getRepos: Projects['getRepos'] = (...args) => this.parts.projects.getRepos(...args)
  readonly getRepo: Projects['getRepo'] = (...args) => this.parts.projects.getRepo(...args)
  readonly getRepoForHost: Projects['getRepoForHost'] = (...args) =>
    this.parts.projects.getRepoForHost(...args)
  readonly getRepoRegistrations: Projects['getRepoRegistrations'] = (...args) =>
    this.parts.projects.getRepoRegistrations(...args)
  readonly getProjects: Projects['getProjects'] = (...args) =>
    this.parts.projects.getProjects(...args)
  readonly updateProject: Projects['updateProject'] = (...args) =>
    this.parts.projects.updateProject(...args)
  readonly getProjectHostSetups: Projects['getProjectHostSetups'] = (...args) =>
    this.parts.projects.getProjectHostSetups(...args)
  readonly createProjectHostSetup: Projects['createProjectHostSetup'] = (...args) =>
    this.parts.projects.createProjectHostSetup(...args)
  readonly updateProjectHostSetup: Projects['updateProjectHostSetup'] = (...args) =>
    this.parts.projects.updateProjectHostSetup(...args)
  readonly deleteProjectHostSetup: Projects['deleteProjectHostSetup'] = (...args) =>
    this.parts.projects.deleteProjectHostSetup(...args)
  readonly getProjectGroup: Projects['getProjectGroup'] = (...args) =>
    this.parts.projects.getProjectGroup(...args)
  readonly getProjectGroups: Projects['getProjectGroups'] = (...args) =>
    this.parts.projects.getProjectGroups(...args)
  readonly createProjectGroup: Projects['createProjectGroup'] = (...args) =>
    this.parts.projects.createProjectGroup(...args)
  readonly updateProjectGroup: Projects['updateProjectGroup'] = (...args) =>
    this.parts.projects.updateProjectGroup(...args)
  readonly updateProjectGroups: Projects['updateProjectGroups'] = (...args) =>
    this.parts.projects.updateProjectGroups(...args)
  readonly setProjectGroupParents: Projects['setProjectGroupParents'] = (...args) =>
    this.parts.projects.setProjectGroupParents(...args)
  readonly deleteProjectGroup: Projects['deleteProjectGroup'] = (...args) =>
    this.parts.projects.deleteProjectGroup(...args)
  readonly moveProjectToGroup: Projects['moveProjectToGroup'] = (...args) =>
    this.parts.projects.moveProjectToGroup(...args)
  readonly getFolderWorkspace: Projects['getFolderWorkspace'] = (...args) =>
    this.parts.projects.getFolderWorkspace(...args)
  readonly getFolderWorkspaces: Projects['getFolderWorkspaces'] = (...args) =>
    this.parts.projects.getFolderWorkspaces(...args)
  readonly createFolderWorkspace: Projects['createFolderWorkspace'] = (...args) =>
    this.parts.projects.createFolderWorkspace(...args)
  readonly updateFolderWorkspace: Projects['updateFolderWorkspace'] = (...args) =>
    this.parts.projects.updateFolderWorkspace(...args)
  readonly removeFolderWorkspace: Projects['removeFolderWorkspace'] = (...args) =>
    this.parts.projects.removeFolderWorkspace(...args)

  readonly addRepo: Repos['addRepo'] = (...args) => this.parts.repos.addRepo(...args)
  readonly updateRepo: Repos['updateRepo'] = (...args) => this.parts.repos.updateRepo(...args)
  readonly removeProjectForHost: Repos['removeProjectForHost'] = (...args) =>
    this.parts.repos.removeProjectForHost(...args)
  readonly reorderRepos: Repos['reorderRepos'] = (...args) => this.parts.repos.reorderRepos(...args)

  readonly peekWorktreeMetaForHost: Metadata['peekWorktreeMetaForHost'] = (...args) =>
    this.parts.metadata.peekWorktreeMetaForHost(...args)
  readonly getWorktreeMeta: Metadata['getWorktreeMeta'] = (...args) =>
    this.parts.metadata.getWorktreeMeta(...args)
  readonly getWorktreeMetaForHost: Metadata['getWorktreeMetaForHost'] = (...args) =>
    this.parts.metadata.getWorktreeMetaForHost(...args)
  readonly getAllWorktreeMeta: Metadata['getAllWorktreeMeta'] = (...args) =>
    this.parts.metadata.getAllWorktreeMeta(...args)
  readonly getAllWorktreeMetaForHost: Metadata['getAllWorktreeMetaForHost'] = (...args) =>
    this.parts.metadata.getAllWorktreeMetaForHost(...args)
  readonly listAllWorktreeMetaEntries: Metadata['listAllWorktreeMetaEntries'] = (...args) =>
    this.parts.metadata.listAllWorktreeMetaEntries(...args)
  readonly setWorktreeMeta: Metadata['setWorktreeMeta'] = (...args) =>
    this.parts.metadata.setWorktreeMeta(...args)
  readonly setWorktreeMetaBatch: Metadata['setWorktreeMetaBatch'] = (...args) =>
    this.parts.metadata.setWorktreeMetaBatch(...args)
  readonly removeWorktreeMeta: Metadata['removeWorktreeMeta'] = (...args) =>
    this.parts.metadata.removeWorktreeMeta(...args)
  readonly removeUnhostedWorktreeMeta: Metadata['removeUnhostedWorktreeMeta'] = (...args) =>
    this.parts.metadata.removeUnhostedWorktreeMeta(...args)
  readonly captureNativeLocalWorktreeMetadataScanExpectation: Metadata['captureNativeLocalWorktreeMetadataScanExpectation'] =
    (...args) => this.parts.metadata.captureNativeLocalWorktreeMetadataScanExpectation(...args)
  readonly pruneSessionlessMissingLocalWorktreeMetadataForRepo: Metadata['pruneSessionlessMissingLocalWorktreeMetadataForRepo'] =
    (...args) => this.parts.metadata.pruneSessionlessMissingLocalWorktreeMetadataForRepo(...args)
  readonly getWorktreeLineage: Metadata['getWorktreeLineage'] = (...args) =>
    this.parts.metadata.getWorktreeLineage(...args)
  readonly getAllWorktreeLineage: Metadata['getAllWorktreeLineage'] = (...args) =>
    this.parts.metadata.getAllWorktreeLineage(...args)
  readonly setWorktreeLineage: Metadata['setWorktreeLineage'] = (...args) =>
    this.parts.metadata.setWorktreeLineage(...args)
  readonly removeWorktreeLineage: Metadata['removeWorktreeLineage'] = (...args) =>
    this.parts.metadata.removeWorktreeLineage(...args)
  readonly getWorkspaceLineage: Metadata['getWorkspaceLineage'] = (...args) =>
    this.parts.metadata.getWorkspaceLineage(...args)
  readonly getAllWorkspaceLineage: Metadata['getAllWorkspaceLineage'] = (...args) =>
    this.parts.metadata.getAllWorkspaceLineage(...args)
  readonly setWorkspaceLineage: Metadata['setWorkspaceLineage'] = (...args) =>
    this.parts.metadata.setWorkspaceLineage(...args)
  readonly removeWorkspaceLineage: Metadata['removeWorkspaceLineage'] = (...args) =>
    this.parts.metadata.removeWorkspaceLineage(...args)

  readonly getCrossStoreWorkspaceLineage: CrossStoreLineage['getCrossStoreWorkspaceLineage'] = (
    ...args
  ) => this.parts.crossStoreLineage.getCrossStoreWorkspaceLineage(...args)
  readonly getAllCrossStoreWorkspaceLineage: CrossStoreLineage['getAllCrossStoreWorkspaceLineage'] =
    (...args) => this.parts.crossStoreLineage.getAllCrossStoreWorkspaceLineage(...args)
  readonly setCrossStoreWorkspaceLineage: CrossStoreLineage['setCrossStoreWorkspaceLineage'] = (
    ...args
  ) => this.parts.crossStoreLineage.setCrossStoreWorkspaceLineage(...args)
  readonly removeCrossStoreWorkspaceLineage: CrossStoreLineage['removeCrossStoreWorkspaceLineage'] =
    (...args) => this.parts.crossStoreLineage.removeCrossStoreWorkspaceLineage(...args)

  readonly setFolderParentLineage: FolderParentLineage['setFolderParentLineage'] = (...args) =>
    this.parts.folderParentLineage.setFolderParentLineage(...args)

  readonly adoptWorktreeIdentity: IdentityAdoption['adoptWorktreeIdentity'] = (...args) =>
    this.parts.identityAdoption.adoptWorktreeIdentity(...args)

  readonly getWorkspaceSession: Sessions['getWorkspaceSession'] = (...args) =>
    this.parts.sessions.getWorkspaceSession(...args)
  readonly getWorkspaceSessionHostIds: Sessions['getWorkspaceSessionHostIds'] = (...args) =>
    this.parts.sessions.getWorkspaceSessionHostIds(...args)
  readonly getAllWorkspaceSessionPartitionIds: Sessions['getAllWorkspaceSessionPartitionIds'] = (
    ...args
  ) => this.parts.sessions.getAllWorkspaceSessionPartitionIds(...args)

  readonly applyLayoutCommand: LayoutCommands['applyLayoutCommand'] = (...args) =>
    this.parts.layoutCommands.applyLayoutCommand(...args)

  readonly listAutomations: Automations['listAutomations'] = (...args) =>
    this.parts.automations.listAutomations(...args)
  readonly listAutomationsForScope: Automations['listAutomationsForScope'] = (...args) =>
    this.parts.automations.listAutomationsForScope(...args)
  readonly createAutomation: Automations['createAutomation'] = (...args) =>
    this.parts.automations.createAutomation(...args)
  readonly updateAutomation: Automations['updateAutomation'] = (...args) =>
    this.parts.automations.updateAutomation(...args)
  readonly updateAutomations: Automations['updateAutomations'] = (...args) =>
    this.parts.automations.updateAutomations(...args)
  readonly deleteAutomation: Automations['deleteAutomation'] = (...args) =>
    this.parts.automations.deleteAutomation(...args)
  readonly automationOwnerPrecondition: Automations['automationOwnerPrecondition'] = (...args) =>
    this.parts.automations.automationOwnerPrecondition(...args)
  readonly automationChangeSelector: Automations['automationChangeSelector'] = (...args) =>
    this.parts.automations.automationChangeSelector(...args)
  readonly assertAutomationOwnerFence: Automations['assertAutomationOwnerFence'] = (...args) =>
    this.parts.automations.assertAutomationOwnerFence(...args)
  readonly listAutomationRuns: Automations['listAutomationRuns'] = (...args) =>
    this.parts.automations.listAutomationRuns(...args)
  readonly listAutomationRunsByAutomation: Automations['listAutomationRunsByAutomation'] = (
    ...args
  ) => this.parts.automations.listAutomationRunsByAutomation(...args)
  readonly listAutomationRunsPage: Automations['listAutomationRunsPage'] = (...args) =>
    this.parts.automations.listAutomationRunsPage(...args)
  readonly getAutomationRunsSnapshot: Automations['getAutomationRunsSnapshot'] = (...args) =>
    this.parts.automations.getAutomationRunsSnapshot(...args)
  readonly isAutomationStorageUnverified: Automations['isAutomationStorageUnverified'] = (
    ...args
  ) => this.parts.automations.isAutomationStorageUnverified(...args)

  readonly getBots: Bots['getBots'] = (...args) => this.parts.bots.getBots(...args)
  readonly getBotsIncludingPending: Bots['getBotsIncludingPending'] = (...args) =>
    this.parts.bots.getBotsIncludingPending(...args)
  readonly saveBot: Bots['saveBot'] = (...args) => this.parts.bots.saveBot(...args)
  readonly removeBot: Bots['removeBot'] = (...args) => this.parts.bots.removeBot(...args)
  readonly saveBotOfferDraft: Bots['saveBotOfferDraft'] = (...args) =>
    this.parts.bots.saveBotOfferDraft(...args)

  readonly addRetiredWorktreeName: RetiredWorktreeNames['addRetiredWorktreeName'] = (...args) =>
    this.parts.retiredWorktreeNames.addRetiredWorktreeName(...args)
  readonly mergeRetiredWorktreeNames: RetiredWorktreeNames['mergeRetiredWorktreeNames'] = (
    ...args
  ) => this.parts.retiredWorktreeNames.mergeRetiredWorktreeNames(...args)
  readonly getRetiredWorktreeNameRegistry: RetiredWorktreeNames['getRetiredWorktreeNameRegistry'] =
    (...args) => this.parts.retiredWorktreeNames.getRetiredWorktreeNameRegistry(...args)
  readonly getRetiredWorktreeNameRegistryForNamespace: RetiredWorktreeNames['getRetiredWorktreeNameRegistryForNamespace'] =
    (...args) => this.parts.retiredWorktreeNames.getRetiredWorktreeNameRegistryForNamespace(...args)
  readonly mergeRetiredWorktreeNamesForNamespace: RetiredWorktreeNames['mergeRetiredWorktreeNamesForNamespace'] =
    (...args) => this.parts.retiredWorktreeNames.mergeRetiredWorktreeNamesForNamespace(...args)

  readonly getSshTargets: SshTargets['getSshTargets'] = (...args) =>
    this.parts.sshTargets.getSshTargets(...args)
  readonly getSshTarget: SshTargets['getSshTarget'] = (...args) =>
    this.parts.sshTargets.getSshTarget(...args)

  readonly getSshRemotePtyLeases: SshLeases['getSshRemotePtyLeases'] = (...args) =>
    this.parts.sshLeases.getSshRemotePtyLeases(...args)

  readonly onStateWritten: Scheduling['onStateWritten'] = (...args) =>
    this.parts.scheduling.onStateWritten(...args)
  readonly onWorktreeMetaWritten: Scheduling['onWorktreeMetaWritten'] = (...args) =>
    this.parts.scheduling.onWorktreeMetaWritten(...args)
  readonly onWorkspaceSessionWritten: Scheduling['onWorkspaceSessionWritten'] = (...args) =>
    this.parts.scheduling.onWorkspaceSessionWritten(...args)
  readonly onWorkspaceSessionOperationEnded: Scheduling['onWorkspaceSessionOperationEnded'] = (
    ...args
  ) => this.parts.scheduling.onWorkspaceSessionOperationEnded(...args)
  readonly getWorkspaceMetadataCursor: Scheduling['getWorkspaceMetadataCursor'] = (...args) =>
    this.parts.scheduling.getWorkspaceMetadataCursor(...args)
  readonly getPtyBindingGeneration: Scheduling['getPtyBindingGeneration'] = (...args) =>
    this.parts.scheduling.getPtyBindingGeneration(...args)
  readonly getPtyBindingGenerations: Scheduling['getPtyBindingGenerations'] = (...args) =>
    this.parts.scheduling.getPtyBindingGenerations(...args)
  readonly getPtyBindingGenerationVersion: Scheduling['getPtyBindingGenerationVersion'] = (
    ...args
  ) => this.parts.scheduling.getPtyBindingGenerationVersion(...args)
  readonly getHeldLayouts: Scheduling['getHeldLayouts'] = (...args) =>
    this.parts.scheduling.getHeldLayouts(...args)

  readonly flush: FlushBarriers['flush'] = (...args) => this.parts.flushBarriers.flush(...args)
  readonly flushAsync: FlushBarriers['flushAsync'] = (...args) =>
    this.parts.flushBarriers.flushAsync(...args)
  readonly flushPendingAsync: FlushBarriers['flushPendingAsync'] = (...args) =>
    this.parts.flushBarriers.flushPendingAsync(...args)
  readonly flushPendingOrThrowAsync: FlushBarriers['flushPendingOrThrowAsync'] = (...args) =>
    this.parts.flushBarriers.flushPendingOrThrowAsync(...args)
  readonly flushFinalOrThrowAsync: FlushBarriers['flushFinalOrThrowAsync'] = (...args) =>
    this.parts.flushBarriers.flushFinalOrThrowAsync(...args)
  readonly markQuitPending: FlushBarriers['markQuitPending'] = (...args) =>
    this.parts.flushBarriers.markQuitPending(...args)
  readonly resumeAfterQuitAborted: FlushBarriers['resumeAfterQuitAborted'] = (...args) =>
    this.parts.flushBarriers.resumeAfterQuitAborted(...args)

  readonly flushOrThrow: Writes['flushOrThrow'] = (...args) =>
    this.parts.writes.flushOrThrow(...args)

  readonly freezeWritesAsync: Storage['freezeWritesAsync'] = (...args) =>
    this.parts.storage.freezeWritesAsync(...args)
  readonly beginProfileMaintenance: Storage['beginMaintenance'] = (...args) =>
    this.parts.storage.beginMaintenance(...args)
}
