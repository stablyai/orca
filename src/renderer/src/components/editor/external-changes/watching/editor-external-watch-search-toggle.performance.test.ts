// @vitest-environment happy-dom
// Perf contract for the Files search reland (#49637): typing and clearing a query must not drop and
// reacquire the Explorer watch, which reopened the host stream and replayed a catch-up each time.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  isWorktreeCatchUpPayload,
  ORCA_WORKTREE_FILE_CHANGE_EVENT
} from '@/runtime/files/watching/worktree-file-change-event'
import { useEditorExternalWatch } from '@/hooks/useEditorExternalWatch'

type StreamHandlers = { onResponse: (response: unknown) => void }

const initial = useAppStore.getState()
const counts = { watch: 0, unwatch: 0, streamOpened: 0, streamClosed: 0, catchUps: 0 }
const countCatchUp = (event: WindowEventMap[typeof ORCA_WORKTREE_FILE_CHANGE_EVENT]): void => {
  if (isWorktreeCatchUpPayload(event.detail.payload)) {
    counts.catchUps++
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(window, {
    api: {
      ...window.api,
      fs: {
        ...window.api?.fs,
        watchWorktree: async () => {
          counts.watch++
        },
        unwatchWorktree: async () => {
          counts.unwatch++
        },
        onFsChanged: () => () => {},
        onFileChanged: () => () => {}
      },
      runtimeEnvironments: {
        ...window.api?.runtimeEnvironments,
        subscribe: async (args: { method: string }, handlers: StreamHandlers) => {
          if (args.method === 'files.watch') {
            counts.streamOpened++
            for (const type of ['starting', 'ready']) {
              handlers.onResponse({
                id: '1',
                ok: true,
                result: { type, subscriptionId: 's1' },
                _meta: { runtimeId: 'r' }
              })
            }
          }
          return {
            unsubscribe: () => {
              counts.streamClosed++
            }
          }
        }
      }
    }
  })
  window.addEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, countCatchUp)
})

afterEach(() => {
  cleanup()
  window.removeEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, countCatchUp)
  vi.useRealTimers()
  useAppStore.setState(initial, true)
})

function showFiles(worktree: Worktree, repo: Repo): void {
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { [repo.id]: [worktree] },
    activeWorktreeId: worktree.id,
    rightSidebarOpen: true,
    rightSidebarTab: 'explorer',
    rightSidebarExplorerView: 'files'
  })
}

async function toggleSearchTenTimes(worktreeId: string): Promise<typeof counts> {
  Object.assign(counts, { watch: 0, unwatch: 0, streamOpened: 0, streamClosed: 0, catchUps: 0 })
  for (let cycle = 0; cycle < 10; cycle++) {
    for (const active of [true, false]) {
      await act(async () => {
        useAppStore.getState().updateFileSearchState(worktreeId, { active })
        await vi.advanceTimersByTimeAsync(50)
      })
    }
  }
  return { ...counts }
}

describe('Explorer watch across Files search toggles', () => {
  it('keeps a local root watched', async () => {
    const worktree = makeWorktree({ id: 'R1::app', repoId: 'R1', path: '/work/app' })
    showFiles(worktree, {
      id: 'R1',
      path: '/src',
      displayName: 'R1',
      badgeColor: '#000',
      addedAt: 0
    })
    renderHook(() => useEditorExternalWatch())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(counts.watch).toBe(1)

    expect(await toggleSearchTenTimes(worktree.id)).toMatchObject({ watch: 0, unwatch: 0 })
  })

  it('keeps a runtime host stream open without catch-ups', async () => {
    const worktree = makeWorktree({
      id: 'R2::app',
      repoId: 'R2',
      path: '/work/app',
      hostId: 'runtime:env-1',
      runtimeOwnerEnvironmentId: 'env-1'
    })
    showFiles(worktree, {
      id: 'R2',
      path: '/src',
      displayName: 'R2',
      badgeColor: '#000',
      addedAt: 0,
      executionHostId: 'runtime:env-1'
    })
    renderHook(() => useEditorExternalWatch())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(counts.streamOpened).toBe(1)

    expect(await toggleSearchTenTimes(worktree.id)).toMatchObject({
      streamOpened: 0,
      streamClosed: 0,
      catchUps: 0
    })
  })
})
