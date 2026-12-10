import { describe, expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import { findFolderWorkspacesById } from '../../persistence/restoring-sessions/folder-workspace-index'
import {
  folderCatalogOf,
  resolveKeyedFolderWorkspace
} from './catalog/workspace-selector-candidates'

function makeFolder(overrides: Partial<FolderWorkspace> & { id: string }): FolderWorkspace {
  return {
    projectGroupId: 'group-1',
    name: `Bot ${overrides.id}`,
    folderPath: `/tmp/bots/${overrides.id}`,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

function makeFolders(count: number): FolderWorkspace[] {
  return Array.from({ length: count }, (_, index) =>
    makeFolder({
      id: `folder-${index}`,
      name: `Bot ${index}`,
      folderPath: `/tmp/bots/bot-${index}`,
      sortOrder: index,
      createdAt: index
    })
  )
}

describe('folder:<id> workspace selector lookup performance', () => {
  it('resolves keyed folders in O(1) without calling getFolderWorkspaces at N=100 and N=1000', () => {
    for (const count of [100, 1000]) {
      const folders = makeFolders(count)
      const getFolderWorkspaces = vi.fn(() => [...folders])
      const store = {
        getFolderWorkspaces,
        getFolderWorkspacesById: (id: string) => findFolderWorkspacesById(folders, id),
        getProjectGroups: () => [],
        getRepos: () => []
      }

      for (let read = 0; read < 20; read += 1) {
        const targetId = `folder-${count - 1}`
        const catalog = folderCatalogOf(store, targetId)
        const resolved = resolveKeyedFolderWorkspace(catalog, `folder:${targetId}`)
        expect(resolved?.id).toBe(targetId)
      }

      expect(getFolderWorkspaces).not.toHaveBeenCalled()
    }
  })

  it('preserves duplicate-id ambiguity checks when using indexed lookup', () => {
    const folders: FolderWorkspace[] = [
      ...makeFolders(10),
      makeFolder({
        id: 'dup-folder',
        projectGroupId: 'group-1',
        name: 'Dup A',
        folderPath: '/tmp/bots/dup-a',
        sortOrder: 1,
        createdAt: 1,
        executionHostId: 'local'
      }),
      makeFolder({
        id: 'dup-folder',
        projectGroupId: 'group-2',
        name: 'Dup B',
        folderPath: '/tmp/bots/dup-b',
        sortOrder: 2,
        createdAt: 2,
        executionHostId: 'runtime:env-1'
      })
    ]
    const store = {
      getFolderWorkspacesById: (id: string) => findFolderWorkspacesById(folders, id),
      getProjectGroups: () => [],
      getRepos: () => []
    }

    const catalog = folderCatalogOf(store, 'dup-folder')
    expect(() => resolveKeyedFolderWorkspace(catalog, 'folder:dup-folder')).toThrow(
      'belongs to 2 folder workspaces'
    )
    expect(resolveKeyedFolderWorkspace(catalog, 'folder:dup-folder', 'local')?.folderPath).toBe(
      '/tmp/bots/dup-a'
    )
  })
})
