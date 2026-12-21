// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { useRuntimeFileListForWorktree } from './quick-open-file-list'
import { useFileExplorerNameFilter } from '@/components/right-sidebar/file-explorer/panel/use-file-explorer-name-filter'

const rpc = vi.hoisted(() => ({
  listRuntimeFiles: vi.fn<() => Promise<string[]>>(),
  cancelRuntimeFileList: vi.fn(),
  searchRuntimeFilePaths: vi.fn<() => Promise<{ files: string[]; truncated: boolean }>>()
}))

vi.mock('@/runtime/files/search/runtime-file-search-client', () => rpc)

const initial = useAppStore.getState()
const REPO_ID = 'repo-16213'
const WORKTREE_PATH = '/repo-16213'
const WORKTREE_ID = `${REPO_ID}::${WORKTREE_PATH}`

beforeEach(() => {
  rpc.listRuntimeFiles.mockReset()
  rpc.cancelRuntimeFileList.mockReset()
  rpc.searchRuntimeFilePaths.mockReset()
  useAppStore.setState({
    repos: [
      {
        id: REPO_ID,
        path: WORKTREE_PATH,
        displayName: 'repo-16213',
        badgeColor: '#000000',
        addedAt: 1,
        executionHostId: 'local'
      }
    ],
    worktreesByRepo: {
      [REPO_ID]: [
        {
          id: WORKTREE_ID,
          repoId: REPO_ID,
          path: WORKTREE_PATH,
          head: 'abc',
          branch: 'main',
          isBare: false,
          isMainWorktree: true,
          displayName: 'main',
          comment: '',
          linkedIssue: null,
          linkedLinearIssue: null,
          linkedPR: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0
        }
      ]
    },
    activeWorktreeId: WORKTREE_ID,
    activeWorkspaceExecutionHostId: 'local'
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
})

describe('file explorer search refresh (#16213)', () => {
  it('re-lists files on the same scope and query when refreshNonce increments', async () => {
    rpc.listRuntimeFiles
      .mockResolvedValueOnce(['old-name.ts'])
      .mockResolvedValueOnce(['renamed-name.ts'])

    const { result, rerender } = renderHook(
      ({ refreshNonce }: { refreshNonce: number }) =>
        useRuntimeFileListForWorktree({
          enabled: true,
          worktreeId: WORKTREE_ID,
          query: 'name',
          refreshNonce
        }),
      { initialProps: { refreshNonce: 0 } }
    )

    await waitFor(() => {
      expect(result.current.files).toEqual(['old-name.ts'])
    })
    expect(rpc.listRuntimeFiles).toHaveBeenCalledTimes(1)

    rerender({ refreshNonce: 1 })
    await waitFor(() => {
      expect(result.current.files).toEqual(['renamed-name.ts'])
    })
    expect(rpc.listRuntimeFiles).toHaveBeenCalledTimes(2)
  })

  it('forwards refreshNonce through useFileExplorerNameFilter so renamed files appear in matches', async () => {
    rpc.listRuntimeFiles
      .mockResolvedValueOnce(['old-name.ts'])
      .mockResolvedValueOnce(['renamed-name.ts'])

    const { result, rerender } = renderHook(
      ({ refreshNonce }: { refreshNonce: number }) =>
        useFileExplorerNameFilter({
          query: 'name',
          activeWorktreeId: WORKTREE_ID,
          worktreePath: WORKTREE_PATH,
          displayRootPath: WORKTREE_PATH,
          showDotfiles: true,
          refreshNonce
        }),
      { initialProps: { refreshNonce: 0 } }
    )

    await waitFor(() => {
      expect(result.current.nameMatches?.matches.map((match) => match.name)).toEqual([
        'old-name.ts'
      ])
    })

    rerender({ refreshNonce: 1 })
    await waitFor(() => {
      expect(result.current.nameMatches?.matches.map((match) => match.name)).toEqual([
        'renamed-name.ts'
      ])
    })
    expect(rpc.listRuntimeFiles).toHaveBeenCalledTimes(2)
  })
})
