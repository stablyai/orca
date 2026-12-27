import type { RuntimeStore } from '../runtime-store-contract'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { withInMemorySessions, type SessionStoreFake } from './in-memory-session-store-fixture'
import { unstubbed } from './store-fake-members'

type RuntimeSettings = ReturnType<RuntimeStore['getSettings']>

export type PartialRuntimeStore = Partial<Omit<RuntimeStore, 'getSettings' | 'parts'>> & {
  parts?: SessionStoreFake['parts']
  // Any persisted setting may be stubbed: the store returns all of them, not just the runtime's.
  getSettings?: () => Partial<RuntimeSettings> &
    Partial<Omit<GlobalSettings, keyof RuntimeSettings>>
}

/** A runtime store fake: sessions live in memory; any other unstubbed write or project-catalog call throws. */
export function partialRuntimeStore(overrides: PartialRuntimeStore = {}): RuntimeStore {
  const { getSettings, ...members } = overrides
  return withInMemorySessions({
    getRepos: () => [],
    getRepo: () => undefined,
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined,
    getGitHubCache: () => ({ pr: {}, issue: {} }),
    addRepo: unstubbed('addRepo'),
    updateRepo: unstubbed('updateRepo'),
    addRetiredWorktreeName: unstubbed('addRetiredWorktreeName'),
    setWorktreeMeta: unstubbed('setWorktreeMeta'),
    setWorktreeMetaBatch: unstubbed('setWorktreeMetaBatch'),
    removeWorktreeMeta: unstubbed('removeWorktreeMeta'),
    getProjects: unstubbed('getProjects'),
    updateProject: unstubbed('updateProject'),
    getProjectHostSetups: unstubbed('getProjectHostSetups'),
    createProjectHostSetup: unstubbed('createProjectHostSetup'),
    updateProjectHostSetup: unstubbed('updateProjectHostSetup'),
    deleteProjectHostSetup: unstubbed('deleteProjectHostSetup'),
    getProjectGroups: unstubbed('getProjectGroups'),
    getProjectGroup: unstubbed('getProjectGroup'),
    createProjectGroup: unstubbed('createProjectGroup'),
    updateProjectGroup: unstubbed('updateProjectGroup'),
    updateProjectGroups: unstubbed('updateProjectGroups'),
    setProjectGroupParents: unstubbed('setProjectGroupParents'),
    deleteProjectGroup: unstubbed('deleteProjectGroup'),
    moveProjectToGroup: unstubbed('moveProjectToGroup'),
    createFolderWorkspace: unstubbed('createFolderWorkspace'),
    updateFolderWorkspace: unstubbed('updateFolderWorkspace'),
    removeFolderWorkspace: unstubbed('removeFolderWorkspace'),
    removeProjectForHost: unstubbed('removeProjectForHost'),
    reorderRepos: unstubbed('reorderRepos'),
    mergeRetiredWorktreeNames: unstubbed('mergeRetiredWorktreeNames'),
    getRetiredWorktreeNameRegistry: unstubbed('getRetiredWorktreeNameRegistry'),
    getRetiredWorktreeNameRegistryForNamespace: unstubbed(
      'getRetiredWorktreeNameRegistryForNamespace'
    ),
    pruneSessionlessMissingLocalWorktreeMetadataForRepo: unstubbed(
      'pruneSessionlessMissingLocalWorktreeMetadataForRepo'
    ),
    getProfileStorageDirectory: () => '',
    removeUnhostedWorktreeMeta: unstubbed('removeUnhostedWorktreeMeta'),
    adoptWorktreeIdentity: unstubbed('adoptWorktreeIdentity'),
    setWorktreeLineage: unstubbed('setWorktreeLineage'),
    removeWorktreeLineage: unstubbed('removeWorktreeLineage'),
    setWorkspaceLineage: unstubbed('setWorkspaceLineage'),
    removeWorkspaceLineage: unstubbed('removeWorkspaceLineage'),
    setFolderParentLineage: unstubbed('setFolderParentLineage'),
    setCrossStoreWorkspaceLineage: unstubbed('setCrossStoreWorkspaceLineage'),
    removeCrossStoreWorkspaceLineage: unstubbed('removeCrossStoreWorkspaceLineage'),
    setGitHubCache: unstubbed('setGitHubCache'),
    onGitHubCacheWritten: unstubbed('onGitHubCacheWritten'),
    onWorktreeMetaWritten: unstubbed('onWorktreeMetaWritten'),
    listAutomationsForScope: unstubbed('listAutomationsForScope'),
    assertAutomationOwnerFence: unstubbed('assertAutomationOwnerFence'),
    automationOwnerPrecondition: unstubbed('automationOwnerPrecondition'),
    automationChangeSelector: unstubbed('automationChangeSelector'),
    getAutomationRunsSnapshot: unstubbed('getAutomationRunsSnapshot'),
    listAutomationRunsByAutomation: unstubbed('listAutomationRunsByAutomation'),
    listAutomationRunsPage: unstubbed('listAutomationRunsPage'),
    createAutomation: unstubbed('createAutomation'),
    updateAutomation: unstubbed('updateAutomation'),
    updateAutomations: unstubbed('updateAutomations'),
    deleteAutomation: unstubbed('deleteAutomation'),
    saveBot: unstubbed('saveBot'),
    removeBot: unstubbed('removeBot'),
    saveBotOfferDraft: unstubbed('saveBotOfferDraft'),
    ...members,
    getSettings: () => ({
      workspaceDir: '',
      nestWorkspaces: false,
      refreshLocalBaseRefOnWorktreeCreate: false,
      branchPrefix: 'none',
      branchPrefixCustom: '',
      ...getSettings?.()
    })
  })
}

/** A persisted folder workspace row as the store returns it. */
export function storeFolderWorkspace(
  fields: Partial<FolderWorkspace> & Pick<FolderWorkspace, 'id' | 'projectGroupId' | 'folderPath'>
): FolderWorkspace {
  return {
    name: fields.id,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0,
    ...fields
  }
}
