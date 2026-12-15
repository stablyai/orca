// @vitest-environment happy-dom
// Perf contract for the Files search reland (#49637): the Explorer watch now stays live through a
// search, so watch-driven git refreshes must still follow only a shown git consumer.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { RightSidebarExplorerView } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import { ORCA_WORKTREE_FILE_CHANGE_EVENT } from '@/runtime/files/watching/worktree-file-change-event'
import { useGitStatusFileWatchRefresh } from './git-status-file-watch-refresh'

const initial = useAppStore.getState()
let fetches = 0

beforeEach(() => {
  vi.useFakeTimers()
  fetches = 0
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  useAppStore.setState(initial, true)
})

function renderRefresh(explorerView: RightSidebarExplorerView) {
  return renderHook(
    (view: RightSidebarExplorerView) =>
      useGitStatusFileWatchRefresh({
        activeConnectionId: null,
        activeRepoSupportsGit: true,
        activeWorktreeId: 'W1',
        runtimeEnvironmentId: null,
        enabled: true,
        fetchStatus: () => {
          fetches++
        },
        gitStatusHugeByWorktree: {},
        isConnectionReady: () => true,
        openFiles: [],
        ownerScoped: false,
        rightSidebarExplorerView: view,
        rightSidebarOpen: true,
        worktreePath: '/repo'
      }),
    { initialProps: explorerView }
  )
}

async function threeFileChanges(): Promise<number> {
  const before = fetches
  for (let index = 0; index < 3; index++) {
    window.dispatchEvent(
      new CustomEvent(ORCA_WORKTREE_FILE_CHANGE_EVENT, {
        detail: {
          runtimeEnvironmentId: null,
          payload: {
            worktreePath: '/repo',
            events: [{ kind: 'update', absolutePath: `/repo/src/${index}.ts` }]
          }
        }
      })
    )
  }
  await act(async () => {
    vi.advanceTimersByTime(500)
  })
  return fetches - before
}

describe('git status refreshes from watch events during a Files search', () => {
  it('runs none while the search covers Files, and one burst refresh once Files shows', async () => {
    useAppStore.setState({ rightSidebarTab: 'explorer', rightSidebarEffectiveTab: null })
    const hook = renderRefresh('search')
    expect(await threeFileChanges()).toBe(0)

    hook.rerender('files')
    expect(await threeFileChanges()).toBe(1)
  })

  it('follows the shown tab, not the stored one', async () => {
    useAppStore.setState({
      rightSidebarTab: 'source-control',
      rightSidebarEffectiveTab: 'explorer'
    })
    renderRefresh('search')
    expect(await threeFileChanges()).toBe(0)

    act(() =>
      useAppStore.setState({
        rightSidebarTab: 'explorer',
        rightSidebarEffectiveTab: 'source-control'
      })
    )
    expect(await threeFileChanges()).toBe(1)
  })
})
