// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FOLDER_WALK_COOLDOWN_MS } from './folder-walk-scheduler'
import { useFileExplorerFolderList } from './use-file-explorer-folder-list'

type Walk = {
  rootPath: string
  resolve: (value: { paths: string[]; truncated: boolean }) => void
  reject: (error: unknown) => void
}

const state: { walks: Walk[]; runtimeConnection: string } = vi.hoisted(() => ({
  walks: [],
  runtimeConnection: 'connected'
}))

vi.mock('@/store/use-app-store-keys', () => ({ useAppStoreKey: () => undefined }))
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeHostStatusSelector: (_id: string, select: (entry: string) => unknown) =>
    select(state.runtimeConnection)
}))
vi.mock('@/runtime/hosts/connections/runtime-host-connection-state', () => ({
  runtimeHostConnectionStateForEntry: (entry: string) => entry
}))
vi.mock('@/runtime/files/reads/runtime-directory-page-client', () => ({
  readRuntimeDirectoryPage: vi.fn()
}))
vi.mock('@/runtime/source-control/git/runtime-git-status-client', () => ({
  getRuntimeGitIgnoredPaths: vi.fn()
}))
vi.mock('@/lib/files/explorer/file-explorer-operation-owner', () => {
  const owner = { kind: 'runtime', environmentId: 'env-1', executionHostId: 'host-1' }
  const route = { target: { kind: 'environment', environmentId: 'env-1' } }
  return {
    useFileListOperationOwner: () => owner,
    getFileExplorerOperationRoute: () => route,
    captureFileExplorerOperationGuard: () => ({ route, assertCurrent: () => {} })
  }
})
vi.mock('./file-explorer-folder-list', () => ({
  readListedFolderEntries: vi.fn(),
  listFileExplorerFolders: ({ rootPath }: { rootPath: string }) =>
    new Promise((resolve, reject) => {
      state.walks.push({ rootPath, resolve, reject })
    })
}))

type Props = { rootPath: string; rescanToken?: number }

function render(initial: Props) {
  return renderHook(
    ({ rootPath, rescanToken }: Props) =>
      useFileExplorerFolderList({
        enabled: true,
        worktreeId: 'wt-1',
        worktreePath: '/repo',
        rootPath,
        showDotfiles: true,
        hideGitIgnored: false,
        rescanToken
      }),
    { initialProps: initial }
  )
}

function changeFolders(): void {
  window.dispatchEvent(
    new CustomEvent('orca:worktree-file-change', {
      detail: {
        runtimeEnvironmentId: 'env-1',
        payload: {
          worktreePath: '/repo',
          events: [{ kind: 'delete', absolutePath: '/repo/out.o' }]
        }
      }
    })
  )
  act(() => {
    vi.advanceTimersByTime(600)
  })
}

beforeEach(() => {
  state.walks = []
  state.runtimeConnection = 'connected'
})

describe('useFileExplorerFolderList', () => {
  it('coalesces structural changes for the active host and worktree only', async () => {
    vi.useFakeTimers()
    const { unmount } = render({ rootPath: '/repo' })
    const change = (runtimeEnvironmentId: string, worktreePath: string, kind: string) =>
      window.dispatchEvent(
        new CustomEvent('orca:worktree-file-change', {
          detail: {
            runtimeEnvironmentId,
            payload: { worktreePath, events: [{ kind, absolutePath: '/repo/empty' }] }
          }
        })
      )
    try {
      await act(async () => state.walks[0].resolve({ paths: [], truncated: false }))
      change('other', '/repo', 'create')
      change('env-1', '/elsewhere', 'delete')
      change('env-1', '/repo', 'update')
      act(() => {
        vi.advanceTimersByTime(1000)
      })
      expect(state.walks).toHaveLength(1)
      change('env-1', '/repo', 'create')
      act(() => {
        vi.advanceTimersByTime(300)
      })
      change('env-1', '/repo', 'delete')
      act(() => {
        vi.advanceTimersByTime(300)
      })
      expect(state.walks).toHaveLength(1)
      act(() => {
        vi.advanceTimersByTime(300)
      })
      expect(state.walks).toHaveLength(2)
    } finally {
      unmount()
      vi.useRealTimers()
    }
  })

  it('finishes a running walk before one follow-up walk for changes that arrived', async () => {
    vi.useFakeTimers()
    const { result, unmount } = render({ rootPath: '/repo' })
    try {
      changeFolders()
      changeFolders()
      expect(state.walks).toHaveLength(1)

      await act(async () => state.walks[0].resolve({ paths: ['empty'], truncated: false }))
      expect(state.walks).toHaveLength(2)
      expect(result.current).toMatchObject({ loading: false, paths: ['empty'] })

      await act(async () => state.walks[1].resolve({ paths: ['next'], truncated: false }))
      expect(state.walks).toHaveLength(2)
      expect(result.current).toMatchObject({ loading: false, paths: ['next'] })
    } finally {
      unmount()
      vi.useRealTimers()
    }
  })

  it('rests after one follow-up walk when changes keep arriving, then walks again', async () => {
    vi.useFakeTimers()
    const { result, unmount } = render({ rootPath: '/repo' })
    const finishWalk = (index: number, path: string): Promise<void> =>
      act(async () => state.walks[index].resolve({ paths: [path], truncated: false }))
    try {
      changeFolders()
      await finishWalk(0, 'first')
      expect(state.walks).toHaveLength(2)

      changeFolders()
      await finishWalk(1, 'second')
      expect(state.walks).toHaveLength(2)
      expect(result.current).toMatchObject({ loading: false, paths: ['second'] })

      // Changes during the rest do not start a walk or delay the next one.
      changeFolders()
      changeFolders()
      expect(state.walks).toHaveLength(2)
      act(() => {
        vi.advanceTimersByTime(FOLDER_WALK_COOLDOWN_MS - 1200)
      })
      expect(state.walks).toHaveLength(3)

      await finishWalk(2, 'third')
      act(() => {
        vi.advanceTimersByTime(FOLDER_WALK_COOLDOWN_MS * 2)
      })
      expect(state.walks).toHaveLength(3)
      expect(result.current).toMatchObject({ loading: false, paths: ['third'] })
    } finally {
      unmount()
      vi.useRealTimers()
    }
  })

  it('drops the pending walk when the search closes during the rest', async () => {
    vi.useFakeTimers()
    const { unmount } = render({ rootPath: '/repo' })
    try {
      for (const index of [0, 1]) {
        changeFolders()
        await act(async () => state.walks[index].resolve({ paths: [], truncated: false }))
      }
      unmount()
      vi.advanceTimersByTime(FOLDER_WALK_COOLDOWN_MS * 2)
      expect(state.walks).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads as pending when A -> B -> A starts a new walk for A', async () => {
    const hook = render({ rootPath: '/repo/a' })
    await act(async () => state.walks[0].resolve({ paths: ['a/one'], truncated: false }))
    expect(hook.result.current).toMatchObject({ loading: false, paths: ['a/one'] })

    hook.rerender({ rootPath: '/repo/b' })
    hook.rerender({ rootPath: '/repo/a' })

    expect(state.walks.map((walk) => walk.rootPath)).toEqual(['/repo/a', '/repo/b', '/repo/a'])
    expect(hook.result.current.loading).toBe(true)
  })

  it('walks again when a runtime host reconnects after a failed walk', async () => {
    const hook = render({ rootPath: '/repo' })
    state.runtimeConnection = 'reconnecting'
    hook.rerender({ rootPath: '/repo' })
    await act(async () => state.walks.at(-1)!.reject(new Error('host offline')))
    expect(hook.result.current.error).not.toBeNull()
    const walksBefore = state.walks.length

    state.runtimeConnection = 'connected'
    hook.rerender({ rootPath: '/repo' })

    expect(state.walks.length).toBe(walksBefore + 1)
    expect(hook.result.current.loading).toBe(true)
  })

  it.each(['checking', 'reconnecting', 'disconnected'])(
    'keeps a complete walk when a runtime host goes through %s',
    async (connection) => {
      const hook = render({ rootPath: '/repo' })
      await act(async () => state.walks[0].resolve({ paths: ['one'], truncated: false }))
      state.runtimeConnection = connection
      hook.rerender({ rootPath: '/repo' })
      state.runtimeConnection = 'connected'
      hook.rerender({ rootPath: '/repo' })

      expect(state.walks).toHaveLength(1)
      expect(hook.result.current).toMatchObject({ loading: false, paths: ['one'] })
    }
  )

  it('walks again on a new rescan token, but not on a plain rerender', async () => {
    const hook = render({ rootPath: '/repo', rescanToken: 0 })
    await act(async () => state.walks[0].resolve({ paths: ['old'], truncated: false }))
    hook.rerender({ rootPath: '/repo', rescanToken: 0 })
    expect(state.walks).toHaveLength(1)

    hook.rerender({ rootPath: '/repo', rescanToken: 1 })

    expect(state.walks).toHaveLength(2)
    expect(hook.result.current.loading).toBe(true)
  })
})
