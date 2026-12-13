// A project group's folder workspace is written to the store before its agent starts. Its caller's
// approval is asked right before that write, as it is before every refusal ahead of it: a caller
// refused or ended meanwhile gets no workspace.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { RuntimeProjectGroupController } from './runtime-project-group-controller'

let root = ''
const createFolderWorkspace = vi.fn(async () => ({ id: 'fw-1', folderPath: root }))

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-group-folder-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** What a launch adds to a group folder create: the trusted caller's approval and its signal. */
type FolderCreateApproval = Pick<
  Parameters<RuntimeProjectGroupController['createFolderWorkspace']>[0],
  'beforeEffect' | 'signal'
>

function createFolder(request: FolderCreateApproval = {}): Promise<unknown> {
  createFolderWorkspace.mockClear()
  const store = {
    getRepos: () => [],
    getProjectGroups: () => [{ id: 'group-1', name: 'Group', parentPath: root }],
    createFolderWorkspace
  }
  const groups = new RuntimeProjectGroupController({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the create reads its group and writes one folder workspace.
    getStore: () => store as unknown as RuntimeStore,
    resolveRepo: async () => {
      throw new Error('A folder workspace create resolves no repo.')
    },
    notifyReposChanged: () => undefined,
    resolveFolderConnectionId: () => null,
    teardownFolderWorkspacePtys: async () => undefined,
    acquireFileWatcherRemoval: async () => ({ finish: async () => undefined }),
    cleanupRemovedFolderWorkspaceState: () => undefined,
    emitWorktreeLifecycle: () => undefined
  })
  return groups.createFolderWorkspace({ projectGroupId: 'group-1', name: 'review', ...request })
}

it('writes the folder workspace of a caller still approved', async () => {
  await createFolder({ beforeEffect: () => {} })

  expect(createFolderWorkspace).toHaveBeenCalledTimes(1)
})

it('writes no folder workspace once its caller is refused', async () => {
  await expect(
    createFolder({
      beforeEffect: () => {
        throw new Error('plugin_approval_revoked')
      }
    })
  ).rejects.toThrow('plugin_approval_revoked')

  expect(createFolderWorkspace).not.toHaveBeenCalled()
})

it('writes no folder workspace once its request ended', async () => {
  const request = new AbortController()
  request.abort(new Error('request_aborted'))

  await expect(createFolder({ signal: request.signal })).rejects.toThrow('request_aborted')

  expect(createFolderWorkspace).not.toHaveBeenCalled()
})
