import { describe, expect, it, vi } from 'vitest'
import { deleteFolderWorkspaceRow } from './folder-workspace-deletion'
import type { RuntimeProjectGroupDependencies } from './runtime-project-group-contract'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { arriveUnlessRemoving } from '../workspaces/lifecycle/workspace-arrival-fence'

function createDeps(folderWorkspaceId: string, teardown: () => Promise<void>) {
  const removeFolderWorkspace = vi.fn(() => true)
  const rawStore = {
    getFolderWorkspaces: () => [
      { id: folderWorkspaceId, projectGroupId: 'group-1', name: 'Docs', folderPath: '/tmp/docs' }
    ],
    getProjectGroups: () => [],
    getBots: () => [],
    getWorkspaceSessionHostIds: () => [],
    removeFolderWorkspace
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal test double implementing only the RuntimeStore methods read by deleteFolderWorkspaceRow.
  const store = rawStore as unknown as RuntimeStore
  const deps: RuntimeProjectGroupDependencies = {
    getStore: () => store,
    resolveRepo: vi.fn(),
    notifyReposChanged: vi.fn(),
    resolveFolderConnectionId: () => null,
    teardownFolderWorkspacePtys: vi.fn(teardown),
    acquireFileWatcherRemoval: vi.fn(async () => ({ finish: async () => undefined })),
    cleanupRemovedFolderWorkspaceState: vi.fn(),
    emitWorktreeLifecycle: vi.fn(),
    isBotGroupHome: () => false
  }
  return { deps, removeFolderWorkspace }
}

function gate() {
  let open!: () => void
  const opened = new Promise<void>((resolve) => (open = resolve))
  return { opened, open }
}

describe('deleteFolderWorkspaceRow arrival fence', () => {
  it('waits for a chat move already committing into the folder before it removes the row', async () => {
    const log: string[] = []
    const { deps, removeFolderWorkspace } = createDeps('fw-a', async () => {
      log.push('teardown')
    })
    removeFolderWorkspace.mockImplementation(() => {
      log.push('remove row')
      return true
    })
    const commit = gate()
    const moving = arriveUnlessRemoving('folder:fw-a', async () => {
      log.push('move start')
      await commit.opened
      log.push('move end')
      return 'moved'
    })
    const deleting = deleteFolderWorkspaceRow(deps, 'fw-a', { discardUnsavedDrafts: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(log).toEqual(['move start'])
    commit.open()
    expect(await moving).toBe('moved')
    await expect(deleting).resolves.toEqual({ deleted: true })
    expect(log).toEqual(['move start', 'move end', 'teardown', 'remove row'])
  })

  it('refuses a chat move into the folder while its removal runs, and admits one after', async () => {
    const teardown = gate()
    const { deps } = createDeps('fw-b', () => teardown.opened)
    const deleting = deleteFolderWorkspaceRow(deps, 'fw-b', { discardUnsavedDrafts: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const commit = vi.fn(async () => 'moved')
    expect(await arriveUnlessRemoving('folder:fw-b', commit)).toBeNull()
    expect(commit).not.toHaveBeenCalled()
    teardown.open()
    await deleting
    expect(await arriveUnlessRemoving('folder:fw-b', commit)).toBe('moved')
  })

  it('lets moves in again when the removal is refused', async () => {
    const { deps } = createDeps('fw-c', async () => {
      throw new Error('teardown failed')
    })
    await expect(
      deleteFolderWorkspaceRow(deps, 'fw-c', { discardUnsavedDrafts: true })
    ).rejects.toThrow('teardown failed')
    expect(await arriveUnlessRemoving('folder:fw-c', async () => 'moved')).toBe('moved')
  })
})
