// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { SourceControlEntryGroups } from '../../../../../../shared/source-control/listing/source-control-section-order'
import type { FlatEntry } from '../listing/use-selection'
import { useSourceControlBulkActions } from './use-bulk-actions'

const mocks = vi.hoisted(() => ({
  bulkStage: vi.fn(),
  bulkUnstage: vi.fn(),
  stageScope: vi.fn()
}))

vi.mock('@/runtime/source-control/git/runtime-git-working-tree-client', () => ({
  bulkStageRuntimeGitPaths: mocks.bulkStage,
  bulkUnstageRuntimeGitPaths: mocks.bulkUnstage,
  stageRuntimeGitWorktreeScope: mocks.stageScope
}))

function deferred<T = void>() {
  let resolve: (value: T) => void = () => {}
  let reject: (error: unknown) => void = () => {}
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const EMPTY_GROUPS: SourceControlEntryGroups = { unstaged: [], staged: [], untracked: [] }

function makeEntry(path: string, area: GitStatusEntry['area'] = 'unstaged'): FlatEntry {
  return {
    key: `key:${path}`,
    area,
    entry: { path, status: 'modified', area }
  }
}

afterEach(() => {
  cleanup()
  mocks.bulkStage.mockReset()
  mocks.bulkUnstage.mockReset()
  mocks.stageScope.mockReset()
})

describe('useSourceControlBulkActions', () => {
  it('keeps the new worktree selection and busy state when a previous worktree stage finishes', async () => {
    const stageA = deferred()
    const stageB = deferred()
    mocks.bulkStage.mockImplementationOnce(() => stageA.promise)
    mocks.bulkStage.mockImplementationOnce(() => stageB.promise)

    const clearSelection = vi.fn()
    const entryB = makeEntry('b.ts')
    const selectedB = new Set([entryB.key])
    const flatB = new Map([[entryB.key, entryB]])

    const { result, rerender } = renderHook(
      ({ worktreeId, selectedKeys, flatEntriesByKey, refresh }) =>
        useSourceControlBulkActions({
          selectedKeys,
          flatEntriesByKey,
          activeRepoTarget: { kind: 'local' },
          activeWorktreeId: worktreeId,
          worktreePath: `/repo/${worktreeId}`,
          grouped: EMPTY_GROUPS,
          isStatusTruncated: false,
          clearSelection,
          refreshActiveGitStatusAfterMutation: refresh
        }),
      {
        initialProps: {
          worktreeId: 'wt-a',
          selectedKeys: new Set<string>(),
          flatEntriesByKey: new Map<string, FlatEntry>(),
          refresh: vi.fn(async () => {})
        }
      }
    )

    let pendingA: Promise<void> = Promise.resolve()
    act(() => {
      pendingA = result.current.handleStageAllPaths(['a.ts'])
    })
    expect(result.current.isExecutingBulk).toBe(true)

    rerender({
      worktreeId: 'wt-b',
      selectedKeys: selectedB,
      flatEntriesByKey: flatB,
      refresh: vi.fn(async () => {})
    })
    expect(result.current.isExecutingBulk).toBe(false)

    let pendingB: Promise<void> = Promise.resolve()
    act(() => {
      pendingB = result.current.handleBulkStage()
    })
    expect(result.current.isExecutingBulk).toBe(true)

    await act(async () => {
      stageA.resolve()
      await pendingA
    })

    expect(clearSelection).not.toHaveBeenCalled()
    expect(result.current.isExecutingBulk).toBe(true)

    await act(async () => {
      stageB.resolve()
      await pendingB
    })

    expect(clearSelection).toHaveBeenCalledTimes(1)
    expect(result.current.isExecutingBulk).toBe(false)
  })

  it('keeps the reselected worktree selection when an old operation finishes after A to B to A', async () => {
    const stageA = deferred()
    mocks.bulkStage.mockImplementationOnce(() => stageA.promise)

    const clearSelection = vi.fn()
    const entryA = makeEntry('a.ts')
    const selectedA = new Set([entryA.key])
    const flatA = new Map([[entryA.key, entryA]])
    const refresh = vi.fn(async () => {})

    const { result, rerender } = renderHook(
      ({ worktreeId, selectedKeys, flatEntriesByKey }) =>
        useSourceControlBulkActions({
          selectedKeys,
          flatEntriesByKey,
          activeRepoTarget: { kind: 'local' },
          activeWorktreeId: worktreeId,
          worktreePath: `/repo/${worktreeId}`,
          grouped: EMPTY_GROUPS,
          isStatusTruncated: false,
          clearSelection,
          refreshActiveGitStatusAfterMutation: refresh
        }),
      {
        initialProps: {
          worktreeId: 'wt-a',
          selectedKeys: new Set<string>(),
          flatEntriesByKey: new Map<string, FlatEntry>()
        }
      }
    )

    let pendingA: Promise<void> = Promise.resolve()
    act(() => {
      pendingA = result.current.handleStageAllPaths(['a.ts'])
    })
    expect(result.current.isExecutingBulk).toBe(true)

    rerender({
      worktreeId: 'wt-b',
      selectedKeys: new Set<string>(),
      flatEntriesByKey: new Map<string, FlatEntry>()
    })
    rerender({ worktreeId: 'wt-a', selectedKeys: selectedA, flatEntriesByKey: flatA })
    expect(result.current.isExecutingBulk).toBe(false)

    await act(async () => {
      stageA.resolve()
      await pendingA
    })

    expect(clearSelection).not.toHaveBeenCalled()
    expect(result.current.isExecutingBulk).toBe(false)
  })
})
