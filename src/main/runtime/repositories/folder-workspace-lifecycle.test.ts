import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../shared/project/groups/project-group-types'
import {
  setPluginHookRunner,
  type PluginHookRunner
} from '../../plugins/hooks/plugin-hook-dispatch'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { deleteFolderWorkspaceRow } from './folder-workspace-deletion'
import type { RuntimeProjectGroupDependencies } from './runtime-project-group-contract'
import { RuntimeProjectGroupController } from './runtime-project-group-controller'

function makeFolderWorkspace(
  input: Pick<FolderWorkspace, 'id' | 'projectGroupId' | 'name' | 'folderPath'>
): FolderWorkspace {
  return {
    id: input.id,
    projectGroupId: input.projectGroupId,
    name: input.name,
    folderPath: input.folderPath,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1
  }
}

function createTestHarness(folderPath: string) {
  const folderWorkspaces: FolderWorkspace[] = []
  const projectGroups: ProjectGroup[] = [
    {
      id: 'group-1',
      name: 'Group',
      parentPath: folderPath,
      connectionId: null,
      parentGroupId: null,
      createdFrom: 'manual',
      tabOrder: 0,
      isCollapsed: false,
      color: null,
      createdAt: 1,
      updatedAt: 1
    }
  ]

  const store: RuntimeStore = {
    getRepos: () => [],
    getRepo: () => undefined,
    addRepo: vi.fn(),
    updateRepo: vi.fn(),
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: vi.fn(),
    setWorktreeMetaBatch: vi.fn(),
    removeWorktreeMeta: vi.fn(),
    getGitHubCache: () => ({}),
    getSettings: () => ({
      workspaceDir: folderPath,
      nestWorkspaces: false,
      refreshLocalBaseRefOnWorktreeCreate: false,
      branchPrefix: 'none',
      branchPrefixCustom: ''
    }),
    getProjectGroups: () => projectGroups,
    getFolderWorkspaces: () => folderWorkspaces,
    createFolderWorkspace: (input) => {
      const workspace = makeFolderWorkspace({
        id: 'fw-1',
        projectGroupId: input.projectGroupId,
        name: input.name ?? 'Folder',
        folderPath: input.folderPath
      })
      folderWorkspaces.push(workspace)
      return workspace
    },
    removeFolderWorkspace: (id) => {
      const index = folderWorkspaces.findIndex((entry) => entry.id === id)
      if (index === -1) {
        return false
      }
      folderWorkspaces.splice(index, 1)
      return true
    },
    getBots: () => [],
    getWorkspaceSessionHostIds: () => []
  }

  const emitWorktreeLifecycle = vi.fn()
  const deps: RuntimeProjectGroupDependencies = {
    getStore: () => store,
    resolveRepo: vi.fn(),
    notifyReposChanged: vi.fn(),
    resolveFolderConnectionId: () => null,
    teardownFolderWorkspacePtys: vi.fn(async () => undefined),
    acquireFileWatcherRemoval: vi.fn(async () => ({ finish: async () => undefined })),
    cleanupRemovedFolderWorkspaceState: vi.fn(),
    emitWorktreeLifecycle
  }

  return { deps, emitWorktreeLifecycle, folderWorkspaces }
}

describe('project-group folder workspace lifecycle emission', () => {
  let folderPath = ''

  beforeEach(async () => {
    folderPath = await mkdtemp(join(tmpdir(), 'orca-folder-lifecycle-'))
  })

  afterEach(async () => {
    setPluginHookRunner(null)
    if (folderPath) {
      await rm(folderPath, { recursive: true, force: true })
    }
  })

  it('emits created lifecycle once without directly invoking workspace.create.after inside createFolderWorkspaceWithPluginHooks', async () => {
    const hookRun = vi.fn<PluginHookRunner['run']>(async (_event, payload) => ({
      kind: 'continue',
      payload
    }))
    setPluginHookRunner({
      wants: (event) => event === 'workspace.create.after',
      run: hookRun
    })
    const { deps, emitWorktreeLifecycle } = createTestHarness(folderPath)
    const controller = new RuntimeProjectGroupController(deps)

    const result = await controller.createFolderWorkspace({
      projectGroupId: 'group-1',
      folderPath,
      name: 'Notes'
    })

    expect(result.folderWorkspace.id).toBe('fw-1')
    expect(emitWorktreeLifecycle).toHaveBeenCalledTimes(1)
    expect(emitWorktreeLifecycle).toHaveBeenCalledWith({
      kind: 'created',
      worktreeId: 'folder:fw-1',
      path: folderPath,
      branch: '',
      workspaceKind: 'folder'
    })
    // `workspace.create.after` is fired by `emitPluginWorktreeLifecycle`, not directly by `createFolderWorkspaceWithPluginHooks`.
    expect(hookRun).not.toHaveBeenCalled()
  })

  it('emits removed lifecycle with workspaceKind: folder on deleteFolderWorkspaceRow', async () => {
    const { deps, emitWorktreeLifecycle, folderWorkspaces } = createTestHarness(folderPath)
    folderWorkspaces.push(
      makeFolderWorkspace({
        id: 'fw-2',
        projectGroupId: 'group-1',
        name: 'Scratch',
        folderPath
      })
    )

    const result = await deleteFolderWorkspaceRow(deps, 'fw-2', {})

    expect(result).toEqual({ deleted: true })
    expect(emitWorktreeLifecycle).toHaveBeenCalledTimes(1)
    expect(emitWorktreeLifecycle).toHaveBeenCalledWith({
      kind: 'removed',
      worktreeId: 'folder:fw-2',
      path: folderPath,
      workspaceKind: 'folder'
    })
  })
})
