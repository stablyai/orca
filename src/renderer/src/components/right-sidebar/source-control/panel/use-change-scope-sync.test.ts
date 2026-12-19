// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitHistoryItem } from '../../../../../../shared/git/history/git-history-types'
import type { GitBranchChangeEntry } from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { GitHistoryPanelState } from '../sync/use-git-history'
import type { SourceControlChangeScope } from './change-scope'
import { useChangeScopeSync } from './use-change-scope-sync'

const commit: GitHistoryItem = { id: 'c1', parentIds: [], subject: 'c1', message: 'c1' }
const changeScope: SourceControlChangeScope = {
  kind: 'commit',
  commit,
  pickedBaseOid: null,
  pickedFromBranchPage: true
}
function loadingHistory(): GitHistoryPanelState {
  return { status: 'loading' }
}

afterEach(cleanup)

describe('useChangeScopeSync', () => {
  it('ignores a second Retry while the first retry is still loading', async () => {
    const entries: GitBranchChangeEntry[] = [{ path: 'a.ts', status: 'modified' }]
    let resolveRetry: (value: GitBranchChangeEntry[]) => void = () => {}
    const loadCommitFiles = vi
      .fn<(item: GitHistoryItem) => Promise<GitBranchChangeEntry[]>>()
      .mockRejectedValueOnce(
        new Error("Error invoking remote method 'git:commitCompare': Error: offline")
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRetry = resolve
          })
      )
      .mockRejectedValue(new Error('offline again'))
    const setCommitScopeFiles = vi.fn()
    const setChangeScope = vi.fn()
    const { result } = renderHook(() =>
      useChangeScopeSync({
        changeScope,
        setChangeScope,
        setCommitScopeFiles,
        gitHistoryState: loadingHistory(),
        statusHead: null,
        loadCommitFiles
      })
    )
    await act(() => Promise.resolve())
    expect(setCommitScopeFiles).toHaveBeenLastCalledWith({
      commitId: 'c1',
      status: 'error',
      error: 'offline'
    })

    const firstLoaded = vi.fn()
    act(() => result.current(firstLoaded))
    // The parent has not rendered the busy row yet, so the Retry button is still live.
    act(() => result.current(vi.fn()))
    await act(async () => resolveRetry(entries))

    expect(loadCommitFiles).toHaveBeenCalledTimes(2)
    expect(firstLoaded).toHaveBeenCalledTimes(1)
    expect(setCommitScopeFiles).toHaveBeenLastCalledWith({
      commitId: 'c1',
      status: 'ready',
      entries
    })
  })

  it('lets the graph history own parent updates for graph-picked commits', () => {
    const graphPicked: SourceControlChangeScope = {
      ...changeScope,
      pickedFromBranchPage: false,
      pickedFromGraphPage: true
    }
    const setChangeScope = vi.fn()
    const setCommitScopeFiles = vi.fn()
    const loadCommitFiles = vi.fn(async () => [])
    const { rerender } = renderHook(
      ({ gitHistoryState }: { gitHistoryState: GitHistoryPanelState }) =>
        useChangeScopeSync({
          changeScope: graphPicked,
          setChangeScope,
          setCommitScopeFiles,
          gitHistoryState,
          statusHead: 'h1',
          loadCommitFiles
        }),
      { initialProps: { gitHistoryState: loadingHistory() } }
    )

    rerender({
      gitHistoryState: {
        status: 'ready',
        result: {
          items: [{ ...commit, parentIds: ['branch-parent'] }],
          hasIncomingChanges: false,
          hasOutgoingChanges: false,
          hasMore: false,
          limit: 50
        }
      }
    })

    expect(setChangeScope).not.toHaveBeenCalled()
    expect(loadCommitFiles).toHaveBeenCalledTimes(1)
  })
})
