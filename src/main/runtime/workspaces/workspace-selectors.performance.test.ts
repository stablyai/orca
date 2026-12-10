// Guards #62908: keyed folder:<id> selector resolution must use O(1) indexed lookup instead of
// copying and sorting the full folder catalog on every local document preview asset/chunk read.
import { describe, expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import { findFolderWorkspacesById } from '../../persistence/restoring-sessions/folder-workspace-index'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type {
  WorkspaceSelectorCandidate,
  WorkspaceSelectorOptions
} from './catalog/workspace-selector-candidates'
import { RuntimeWorkspaceSelectors } from './workspace-selectors'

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

function resolveCandidateViaProduction(
  folders: FolderWorkspace[],
  getFolderWorkspaces: () => FolderWorkspace[],
  selector: string,
  options?: WorkspaceSelectorOptions
): Promise<WorkspaceSelectorCandidate> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RuntimeWorkspaceSelectors.resolveWorkspaceCandidate reads only store folder/group/repo getters for folder:<id> selectors.
  const store = {
    getFolderWorkspaces,
    getFolderWorkspacesById: (id: string) => findFolderWorkspacesById(folders, id),
    getProjectGroups: () => [],
    getRepos: () => []
  } as unknown as RuntimeStore
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: invoking the protected production method directly on a minimal receiver with `store` exercises line 208 without constructing the full runtime mixin chain.
  const proto = RuntimeWorkspaceSelectors.prototype as unknown as {
    resolveWorkspaceCandidate: (
      this: { store: RuntimeStore },
      selector: string,
      options?: WorkspaceSelectorOptions
    ) => Promise<WorkspaceSelectorCandidate>
  }
  return proto.resolveWorkspaceCandidate.call({ store }, selector, options)
}

describe('folder:<id> workspace selector lookup performance', () => {
  it('resolves keyed folders through resolveWorkspaceCandidate in O(1) without calling getFolderWorkspaces at N=100 and N=1000', async () => {
    for (const count of [100, 1000]) {
      const folders = makeFolders(count)
      const getFolderWorkspaces = vi.fn(() => [...folders])

      for (let read = 0; read < 20; read += 1) {
        const targetId = `folder-${count - 1}`
        const candidate = await resolveCandidateViaProduction(
          folders,
          getFolderWorkspaces,
          `folder:${targetId}`
        )
        expect(candidate).toMatchObject({ kind: 'folder', folder: { id: targetId } })
      }

      expect(getFolderWorkspaces).not.toHaveBeenCalled()
    }
  })

  it('preserves duplicate-id ambiguity checks through resolveWorkspaceCandidate', async () => {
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
    const getFolderWorkspaces = vi.fn(() => [...folders])

    await expect(
      resolveCandidateViaProduction(folders, getFolderWorkspaces, 'folder:dup-folder')
    ).rejects.toThrow('belongs to 2 folder workspaces')
    const scoped = await resolveCandidateViaProduction(
      folders,
      getFolderWorkspaces,
      'folder:dup-folder',
      { requiredHostId: 'local' }
    )
    expect(scoped).toMatchObject({
      kind: 'folder',
      folder: { id: 'dup-folder', folderPath: '/tmp/bots/dup-a' }
    })
    expect(getFolderWorkspaces).not.toHaveBeenCalled()
  })
})
