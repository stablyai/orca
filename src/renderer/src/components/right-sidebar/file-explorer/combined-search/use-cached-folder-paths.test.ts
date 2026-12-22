// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DirCache, TreeNode } from '../tree/file-explorer-types'
import { useCachedFolderPaths } from './use-cached-folder-paths'

const { checkIgnored } = vi.hoisted(() => ({ checkIgnored: vi.fn() }))

vi.mock('@/runtime/source-control/git/runtime-git-status-client', () => ({
  getRuntimeGitIgnoredPaths: checkIgnored
}))
vi.mock('../../source-control/sync/worktree-git-owner-target', () => ({
  getWorktreeGitOwnerTarget: () => ({ kind: 'local' })
}))
vi.mock('@/lib/workspace/ownership/connection-context', () => ({ getConnectionId: () => null }))
vi.mock('../navigation/file-explorer-operation-owner', () => {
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

afterEach(cleanup)

it('drops an ignored folder that sits under a collapsed parent', async () => {
  checkIgnored.mockResolvedValue(['packages/dist'])
  const { result } = renderHook(() =>
    useCachedFolderPaths({
      enabled: true,
      activeWorktreeId: 'wt',
      worktreePath: '/repo',
      dirCache,
      treeIgnoredSet: new Set(),
      hideIgnored: true
    })
  )
  await waitFor(() => expect(result.current).toEqual(['packages', 'packages/app']))
  expect(checkIgnored.mock.calls[0]?.[1]).toEqual(['packages', 'packages/app', 'packages/dist'])
})
