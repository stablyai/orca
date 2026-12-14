import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import {
  setAppEnvironment,
  type AppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
import { nativeChatScratchFolderFor } from '../../native-chat/conversation-files/native-chat-scratch-folder'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import { RuntimeFileAccess } from './file-access'

let tempRoot: string | undefined
let scratchFolder: string | undefined
const appRoot = join(tmpdir(), 'orca-file-access-workspace-proof')

setAppEnvironment({
  getPath: (name) => join(appRoot, name),
  getAppPath: () => appRoot,
  getVersion: () => 'test',
  isPackaged: () => false,
  onWillQuit: () => undefined,
  exit: () => undefined,
  getAppMetrics: () => []
} as AppEnvironment)

afterEach(async () => {
  await Promise.all(
    [tempRoot, scratchFolder, appRoot]
      .filter((path): path is string => Boolean(path))
      .map((path) => rm(path, { recursive: true, force: true }))
  )
  tempRoot = undefined
  scratchFolder = undefined
})

function createStore(folderWorkspaces: FolderWorkspace[], workspaceDir = '') {
  return {
    getRepos: () => [],
    getFolderWorkspaces: () => folderWorkspaces,
    getProjectGroups: () => [],
    getSettings: () => ({ workspaceDir })
  }
}

function folderWorktree(workspace: FolderWorkspace): {
  id: string
  repoId: string
  path: string
  hostId: 'local'
} {
  return {
    id: `folder:${workspace.id}`,
    repoId: `folder:${workspace.projectGroupId}`,
    path: workspace.folderPath,
    hostId: 'local'
  }
}

async function createFolderWorkspaceFixture(): Promise<{
  workspace: FolderWorkspace
  filePath: string
}> {
  tempRoot = await mkdtemp(join(tmpdir(), 'orca-runtime-workspace-proof-'))
  const folderPath = join(tempRoot, 'workspace')
  await mkdir(folderPath)
  const filePath = join(folderPath, 'note.md')
  await writeFile(filePath, '# note')
  return {
    workspace: {
      id: 'selected-folder',
      projectGroupId: 'selected-project',
      name: 'Selected folder',
      folderPath
    } as FolderWorkspace,
    filePath
  }
}

async function createScratchFileFixture(): Promise<{ scratchRoot: string }> {
  scratchFolder = nativeChatScratchFolderFor(getProfileUserDataPath(), crypto.randomUUID())
  await mkdir(scratchFolder, { recursive: true })
  await writeFile(join(scratchFolder, 'note.md'), '# scratch')
  return { scratchRoot: scratchFolder }
}

function createRuntimeFileAccess(workspace: FolderWorkspace, folderWorkspaces: FolderWorkspace[]) {
  const worktree = folderWorktree(workspace)
  const store = createStore(folderWorkspaces)
  return {
    worktree,
    access: new RuntimeFileAccess({
      requireStore: () => store as never,
      resolveRuntimeFileTarget: async (selector) => {
        if (selector.startsWith('path:')) {
          const path = selector.slice('path:'.length)
          return {
            worktree: { ...worktree, id: selector, path } as never,
            executionHostId: 'local'
          }
        }
        return { worktree: worktree as never, executionHostId: 'local' }
      },
      openFile: () => undefined,
      openDiff: () => undefined
    })
  }
}

describe('RuntimeFileAccess workspace metadata proof', () => {
  it('accepts a regular file in the concrete selected folder workspace', async () => {
    const { workspace, filePath } = await createFolderWorkspaceFixture()
    const store = createStore([workspace])
    const worktree = folderWorktree(workspace)
    const access = new RuntimeFileAccess({
      requireStore: () => store as never,
      resolveRuntimeFileTarget: async () => ({
        worktree: worktree as never,
        executionHostId: 'local'
      }),
      openFile: () => undefined,
      openDiff: () => undefined
    })

    const result = await access.statRuntimeFile(`id:${worktree.id}`, 'note.md', true, {
      workspaceId: worktree.id,
      executionHostId: 'local',
      expectedRootPath: worktree.path,
      expectedFilePath: filePath
    })

    expect(result.isFile).toBe(true)
    expect(result.isInsideWorkspace).toBe(true)
    expect(result.verifiedWorkspace).toEqual({
      workspaceId: worktree.id,
      executionHostId: 'local',
      expectedRootPath: worktree.path,
      expectedFilePath: filePath
    })
    expect(filePath).toBe(join(worktree.path, 'note.md'))
  })

  it('rejects a distinct folder workspace that shares the selected root', async () => {
    const { workspace } = await createFolderWorkspaceFixture()
    const sameRootWorkspace = {
      ...workspace,
      id: 'same-root-folder',
      name: 'Same root folder'
    }
    const { access, worktree } = createRuntimeFileAccess(workspace, [workspace, sameRootWorkspace])

    const result = await access.statRuntimeFile(`id:${worktree.id}`, 'note.md', true, {
      workspaceId: worktree.id,
      executionHostId: 'local',
      expectedRootPath: worktree.path,
      expectedFilePath: join(worktree.path, 'note.md')
    })

    expect(result.isInsideWorkspace).toBe(false)
  })

  it('rejects a file owned by a distinct nested folder workspace', async () => {
    const { workspace } = await createFolderWorkspaceFixture()
    const nestedPath = join(workspace.folderPath, 'nested')
    await mkdir(nestedPath)
    await writeFile(join(nestedPath, 'nested-note.md'), '# nested note')
    const nestedWorkspace = {
      ...workspace,
      id: 'nested-folder',
      name: 'Nested folder',
      folderPath: nestedPath
    }
    const { access, worktree } = createRuntimeFileAccess(workspace, [workspace, nestedWorkspace])

    const result = await access.statRuntimeFile(
      `id:${worktree.id}`,
      join('nested', 'nested-note.md'),
      true,
      {
        workspaceId: worktree.id,
        executionHostId: 'local',
        expectedRootPath: worktree.path,
        expectedFilePath: join(worktree.path, 'nested', 'nested-note.md')
      }
    )

    expect(result.isInsideWorkspace).toBe(false)
  })

  it('accepts a file when the selected folder is the unique deepest workspace', async () => {
    const { workspace } = await createFolderWorkspaceFixture()
    const nestedPath = join(workspace.folderPath, 'nested')
    await mkdir(nestedPath)
    await writeFile(join(nestedPath, 'nested-note.md'), '# nested note')
    const nestedWorkspace = {
      ...workspace,
      id: 'nested-folder',
      name: 'Nested folder',
      folderPath: nestedPath
    }
    const { access, worktree } = createRuntimeFileAccess(nestedWorkspace, [
      workspace,
      nestedWorkspace
    ])

    const result = await access.statRuntimeFile(`id:${worktree.id}`, 'nested-note.md', true, {
      workspaceId: worktree.id,
      executionHostId: 'local',
      expectedRootPath: worktree.path,
      expectedFilePath: join(worktree.path, 'nested-note.md')
    })

    expect(result.isInsideWorkspace).toBe(true)
  })

  it('does not prove a chat scratch path as the selected folder workspace', async () => {
    const { workspace } = await createFolderWorkspaceFixture()
    const { scratchRoot } = await createScratchFileFixture()
    const { access, worktree } = createRuntimeFileAccess(workspace, [workspace])

    const result = await access.statRuntimeFile(`path:${scratchRoot}`, 'note.md', true, {
      workspaceId: worktree.id,
      executionHostId: 'local'
    })

    expect(result.isFile).toBe(false)
    expect(result.isInsideWorkspace).toBe(false)
    expect(result.verifiedWorkspace).toBeUndefined()
    expect(result.workspaceProofStatus).toBe('stale')
  })

  it('keeps ordinary chat scratch stats available without a containment proof', async () => {
    const { workspace } = await createFolderWorkspaceFixture()
    const { scratchRoot } = await createScratchFileFixture()
    const { access } = createRuntimeFileAccess(workspace, [workspace])

    const result = await access.statRuntimeFile(`path:${scratchRoot}`, 'note.md')

    expect(result.isFile).toBe(true)
    expect(result.isInsideWorkspace).toBeUndefined()
    expect(result.verifiedWorkspace).toBeUndefined()
  })

  it('accepts a resolved Git worktree selector bound to its captured host', async () => {
    const { workspace } = await createFolderWorkspaceFixture()
    const worktree = { ...folderWorktree(workspace), id: 'git-worktree' }
    const access = new RuntimeFileAccess({
      requireStore: () => createStore([], tempRoot) as never,
      resolveRuntimeFileTarget: async () => ({
        worktree: worktree as never,
        executionHostId: 'local'
      }),
      openFile: () => undefined,
      openDiff: () => undefined
    })

    const result = await access.statRuntimeFile('id:git-worktree', 'note.md', true, {
      workspaceId: 'git-worktree',
      executionHostId: 'local',
      expectedRootPath: worktree.path,
      expectedFilePath: join(worktree.path, 'note.md')
    })

    expect(result.isInsideWorkspace).toBe(true)
    expect(result.verifiedWorkspace).toEqual({
      workspaceId: 'git-worktree',
      executionHostId: 'local',
      expectedRootPath: worktree.path,
      expectedFilePath: join(worktree.path, 'note.md')
    })
  })
  it('rejects a workspace proof captured before the same workspace moved', async () => {
    const { workspace, filePath } = await createFolderWorkspaceFixture()
    const movedRoot = join(tempRoot!, 'moved-workspace')
    await mkdir(movedRoot)
    await writeFile(join(movedRoot, 'note.md'), '# moved note')
    const movedWorkspace = { ...workspace, folderPath: movedRoot }
    const worktree = { ...folderWorktree(movedWorkspace), path: movedRoot }
    const store = createStore([movedWorkspace])
    const access = new RuntimeFileAccess({
      requireStore: () => store as never,
      resolveRuntimeFileTarget: async () => ({
        worktree: worktree as never,
        executionHostId: 'local'
      }),
      openFile: () => undefined,
      openDiff: () => undefined
    })

    const result = await access.statRuntimeFile(`id:${worktree.id}`, 'note.md', true, {
      workspaceId: worktree.id,
      executionHostId: 'local',
      expectedRootPath: workspace.folderPath,
      expectedFilePath: filePath
    })

    expect(result.isFile).toBe(false)
    expect(result.verifiedWorkspace).toBeUndefined()
    expect(result.isInsideWorkspace).toBe(false)
    expect(result.workspaceProofStatus).toBe('stale')
  })

  it('returns a stale proof before statting a missing file in the moved workspace', async () => {
    const { workspace, filePath } = await createFolderWorkspaceFixture()
    const movedRoot = join(tempRoot!, 'moved-workspace')
    await mkdir(movedRoot)
    const movedWorkspace = { ...workspace, folderPath: movedRoot }
    const worktree = { ...folderWorktree(movedWorkspace), path: movedRoot }
    const access = new RuntimeFileAccess({
      requireStore: () => createStore([movedWorkspace]) as never,
      resolveRuntimeFileTarget: async () => ({
        worktree: worktree as never,
        executionHostId: 'local'
      }),
      openFile: () => undefined,
      openDiff: () => undefined
    })

    await expect(
      access.statRuntimeFile(`id:${worktree.id}`, 'note.md', true, {
        workspaceId: worktree.id,
        executionHostId: 'local',
        expectedRootPath: workspace.folderPath,
        expectedFilePath: filePath
      })
    ).resolves.toMatchObject({
      isInsideWorkspace: false,
      workspaceProofStatus: 'stale'
    })
  })

  it('keeps an ordinary unscoped missing file stat as ENOENT', async () => {
    const { workspace } = await createFolderWorkspaceFixture()
    const { access, worktree } = createRuntimeFileAccess(workspace, [workspace])

    await expect(access.statRuntimeFile(`id:${worktree.id}`, 'missing.md')).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it.skipIf(process.platform !== 'win32')(
    'rejects stale proof paths when distinct NTFS directories differ only by Unicode normalization',
    async () => {
      tempRoot = await mkdtemp(join(tmpdir(), 'orca-unicode-workspace-proof-'))
      const composedRoot = join(tempRoot, 'caf\u00e9')
      const decomposedRoot = join(tempRoot, 'cafe\u0301')
      await mkdir(composedRoot)
      await mkdir(decomposedRoot)
      const composedFile = join(composedRoot, 'note.md')
      const decomposedFile = join(decomposedRoot, 'note.md')
      await writeFile(composedFile, 'captured file')
      await writeFile(decomposedFile, 'current file')
      expect(await realpath(composedRoot)).not.toBe(await realpath(decomposedRoot))

      const workspace = {
        id: 'unicode-folder',
        projectGroupId: 'unicode-project',
        name: 'Unicode folder',
        folderPath: decomposedRoot
      } as FolderWorkspace
      const { access, worktree } = createRuntimeFileAccess(workspace, [workspace])
      const result = await access.statRuntimeFile(`id:${worktree.id}`, 'note.md', true, {
        workspaceId: worktree.id,
        executionHostId: 'local',
        expectedRootPath: composedRoot,
        expectedFilePath: composedFile
      })

      expect(result.isInsideWorkspace).toBe(false)
      expect(result.workspaceProofStatus).toBe('stale')
    }
  )
})
