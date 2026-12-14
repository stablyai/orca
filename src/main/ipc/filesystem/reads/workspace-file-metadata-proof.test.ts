import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type * as WorkspaceFileProofModule from '../../../filesystem/local-file-io/workspace-file-proof'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isPathInsideExactWorkspace } from './workspace-file-metadata-proof'

const { resolveDesktopAuthorizedPath } = vi.hoisted(() => ({
  resolveDesktopAuthorizedPath: vi.fn(async (path: string) => path)
}))
const { isCanonicalFileOwnedByWorkspace } = vi.hoisted(() => ({
  isCanonicalFileOwnedByWorkspace: vi.fn(async () => true)
}))
const { getRegisteredWorktreeRootPaths } = vi.hoisted(() => ({
  getRegisteredWorktreeRootPaths: vi.fn(async () => [])
}))
vi.mock('../access/local-file-access-resolution', () => ({ resolveDesktopAuthorizedPath }))
vi.mock('../../../filesystem/local-file-io/workspace-file-proof', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceFileProofModule>()
  return { ...actual, isCanonicalFileOwnedByWorkspace }
})
vi.mock('../../worktrees/removal/registered-worktree-roots-cache', () => ({
  getRegisteredWorktreeRootPaths
}))

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
let tempRoot: string | undefined

afterEach(async () => {
  Object.defineProperty(process, 'platform', originalPlatformDescriptor)
  resolveDesktopAuthorizedPath.mockClear()
  resolveDesktopAuthorizedPath.mockImplementation(async (path: string) => path)
  isCanonicalFileOwnedByWorkspace.mockClear()
  getRegisteredWorktreeRootPaths.mockClear()
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true })
    tempRoot = undefined
  }
})

describe('desktop workspace metadata proof', () => {
  it('does not resolve an unrelated stopped WSL folder workspace', async () => {
    Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'win32' })
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-desktop-workspace-proof-'))
    const rootPath = join(tempRoot, 'workspace')
    await mkdir(rootPath)
    const filePath = join(rootPath, 'note.md')
    await writeFile(filePath, '# note')
    const selected = {
      id: 'selected-folder',
      projectGroupId: 'project',
      name: 'Selected folder',
      folderPath: rootPath
    } as FolderWorkspace
    const unrelated = {
      ...selected,
      id: 'stopped-wsl-folder',
      folderPath: '\\\\wsl.localhost\\StoppedDistro\\home\\user\\workspace'
    } as FolderWorkspace
    const store = {
      getFolderWorkspace: (id: string) => (id === selected.id ? selected : undefined),
      getProjectGroups: () => [],
      getFolderWorkspaces: () => [selected, unrelated]
    }

    let unrelatedRootResolved = false
    resolveDesktopAuthorizedPath.mockImplementation(async (path: string) => {
      if (path === unrelated.folderPath) {
        unrelatedRootResolved = true
        throw new Error('Unrelated WSL workspace must stay untouched')
      }
      return path
    })

    const result = await isPathInsideExactWorkspace(
      filePath,
      folderWorkspaceKey(selected.id),
      false,
      true,
      store as never
    )

    expect(result.isInsideWorkspace).toBe(true)
    expect(unrelatedRootResolved).toBe(false)
  })

  it('rejects a stale captured root or file path before proving a replacement workspace file', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-desktop-workspace-stale-proof-'))
    const currentRoot = join(tempRoot, 'current')
    const capturedRoot = join(tempRoot, 'captured')
    await mkdir(currentRoot)
    await mkdir(capturedRoot)
    const currentFile = join(currentRoot, 'note.md')
    const capturedFile = join(capturedRoot, 'note.md')
    await writeFile(currentFile, 'replacement')
    await writeFile(capturedFile, 'captured')
    const selected = {
      id: 'selected-folder',
      projectGroupId: 'project',
      name: 'Selected folder',
      folderPath: currentRoot
    } as FolderWorkspace
    const store = {
      getFolderWorkspace: (id: string) => (id === selected.id ? selected : undefined),
      getProjectGroups: () => [],
      getFolderWorkspaces: () => [selected]
    }
    const workspaceId = folderWorkspaceKey(selected.id)

    await expect(
      isPathInsideExactWorkspace(currentFile, workspaceId, false, true, store as never, {
        workspaceId,
        executionHostId: 'local',
        expectedRootPath: capturedRoot,
        expectedFilePath: currentFile
      })
    ).resolves.toMatchObject({ isInsideWorkspace: false, workspaceProofStatus: 'stale' })
    await expect(
      isPathInsideExactWorkspace(currentFile, workspaceId, false, true, store as never, {
        workspaceId,
        executionHostId: 'local',
        expectedRootPath: currentRoot,
        expectedFilePath: capturedFile
      })
    ).resolves.toMatchObject({ isInsideWorkspace: false, workspaceProofStatus: 'stale' })
  })
})
