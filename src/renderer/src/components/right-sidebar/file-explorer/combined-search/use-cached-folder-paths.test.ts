// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DirCache, TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { useCachedFolderPaths } from './use-cached-folder-paths'

const { checkIgnored } = vi.hoisted(() => ({ checkIgnored: vi.fn() }))

vi.mock('@/runtime/source-control/git/runtime-git-status-client', () => ({
  getRuntimeGitIgnoredPaths: checkIgnored
}))
vi.mock('../../source-control/sync/worktree-git-owner-target', () => ({
  getWorktreeGitOwnerTarget: () => ({ kind: 'local' })
}))
vi.mock('@/lib/workspace/ownership/connection-context', () => ({ getConnectionId: () => null }))
vi.mock('@/lib/files/explorer/file-explorer-operation-owner', () => {
  const owner = { kind: 'local' }
  return { useFileListOperationOwner: () => owner, getFileExplorerOperationOwner: () => owner }
})

function folder(relativePath: string): TreeNode {
  return {
    name: relativePath.split('/').at(-1)!,
    path: `/repo/${relativePath}`,
    relativePath,
    isDirectory: true,
    depth: 0
  }
}

const dirCache: Record<string, DirCache> = {
  '/repo': { children: [folder('packages')] },
  // The parent is collapsed, so the tree never checked these rows.
  '/repo/packages': {
    children: [folder('packages/app'), folder('packages/dist')]
  }
}

const noIgnoredPaths = new Set<string>()

afterEach(() => {
  cleanup()
  checkIgnored.mockReset()
})

function renderCachedFolders(hideIgnored = true) {
  return renderHook(() =>
    useCachedFolderPaths({
      enabled: true,
      activeWorktreeId: 'wt',
      worktreePath: '/repo',
      dirCache,
      treeIgnoredSet: noIgnoredPaths,
      hideIgnored
    })
  )
}

it('drops an ignored folder that sits under a collapsed parent', async () => {
  checkIgnored.mockResolvedValue(['packages/dist'])
  const { result } = renderCachedFolders()
  expect(result.current).toEqual([])
  await waitFor(() => expect(result.current).toEqual(['packages', 'packages/app']))
  expect(checkIgnored.mock.calls[0]?.[1]).toEqual(['packages', 'packages/app', 'packages/dist'])
})

it('leaves unchecked folders out when the ignore check fails', async () => {
  checkIgnored.mockRejectedValue(new Error('offline'))
  const { result } = renderCachedFolders()
  await act(async () => {})
  expect(checkIgnored).toHaveBeenCalledOnce()
  expect(result.current).toEqual([])
})

it('lists every cached folder without a check when ignored files are shown', () => {
  const { result } = renderCachedFolders(false)
  expect(result.current).toEqual(['packages', 'packages/app', 'packages/dist'])
  expect(checkIgnored).not.toHaveBeenCalled()
})
