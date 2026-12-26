import type { RuntimeStore } from '../runtime-store-contract'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { withInMemorySessions, type SessionStoreFake } from './in-memory-session-store-fixture'

type RuntimeSettings = ReturnType<RuntimeStore['getSettings']>

export type PartialRuntimeStore = Partial<Omit<RuntimeStore, 'getSettings' | 'parts'>> & {
  parts?: SessionStoreFake['parts']
  // Any persisted setting may be stubbed: the store returns all of them, not just the runtime's.
  getSettings?: () => Partial<RuntimeSettings> &
    Partial<Omit<GlobalSettings, keyof RuntimeSettings>>
}

function unstubbed(member: string): () => never {
  return () => {
    throw new Error(`runtime store fake does not stub ${member}`)
  }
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
