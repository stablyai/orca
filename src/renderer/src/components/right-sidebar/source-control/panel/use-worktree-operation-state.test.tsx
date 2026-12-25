// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { GitHistoryResult } from '../../../../../../shared/git/history/git-history-types'
import type {
  GitStatusEntry,
  GitUpstreamStatus
} from '../../../../../../shared/git/status/git-status-types'
import { useSourceControlCommitAction } from '../commit/use-commit-action'
import { useSourceControlWorktreeOperationState } from './use-worktree-operation-state'

const STAGED: GitStatusEntry = {
  path: 'a.ts',
  status: 'modified',
  area: 'staged',
  indexOid: 'blob-new'
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('keeps a failed commit or push notice while it is true and drops it once status shows it done', async () => {
  const history: GitHistoryResult = {
    items: [
      { id: 'c3', parentIds: ['c2'], subject: 'Add a', message: 'PROJ-1 Add a\n' },
      { id: 'c1', parentIds: [], subject: 'init', message: 'init' }
    ],
    hasIncomingChanges: false,
    hasOutgoingChanges: true,
    hasMore: false,
    limit: 50
  }
  vi.stubGlobal('api', {
    git: {
      commit: async () => ({ success: false, error: 'lint failed' }),
      history: async () => history
    }
  })
  const status = (head: string, entries: GitStatusEntry[], ahead: number, branchName = 'main') => {
    const remoteStatus: GitUpstreamStatus = { hasUpstream: true, ahead, behind: 0 }
    useAppStore.setState({
      gitStatusByWorktree: { wt: entries },
      gitStatusHeadByWorktree: { wt: head }
    })
    return { activeGitStatusHead: head, branchName, entries, remoteStatus }
  }
  const target = { kind: 'local' as const }
  const { result, rerender } = renderHook(
    (props: ReturnType<typeof status>) => {
      const state = useSourceControlWorktreeOperationState({
        ...props,
        activeConnectionId: null,
        activeRepoTarget: target,
        activeWorktreeId: 'wt',
        activeWorktreeInstanceId: 'instance',
        conflictOperation: 'unknown',
        worktreePath: '/repo'
      })
      const commit = useSourceControlCommitAction({
        ...state,
        activeRepoTarget: target,
        activeWorktree: null,
        activeWorktreeId: 'wt',
        beginGitBranchCompareRequest: () => {},
        branchName: props.branchName,
        compareBaseRef: null,
        displayedUpstream: props.remoteStatus,
        entries: props.entries,
        head: props.activeGitStatusHead,
        refreshActiveGitStatusAfterMutation: async () => {},
        refreshBranchCompareRef: { current: async () => {} },
        refreshGitHistoryRef: { current: async () => {} },
        unresolvedConflictCount: 0,
        worktreePath: '/repo'
      })
      return { ...state, ...commit }
    },
    { initialProps: status('c1', [STAGED], 0) }
  )
  const { operationStore, updateCommitDraft, handleCommit } = result.current
  const notices = () => [
    operationStore.getState().commitError,
    operationStore.getState().remoteActionError?.message
  ]

  updateCommitDraft('Add a')
  expect(await handleCommit()).toBe(false)
  operationStore.setState({
    remoteActionError: {
      kind: 'push',
      message: 'Push failed',
      rawError: 'hook',
      branchName: 'main'
    }
  })
  // The upstream counts here still predate the unpushed commit.
  expect(notices()).toEqual(['lint failed', 'Push failed'])

  // Someone else commits, then an autostash rebase leaves the file unstaged.
  rerender(status('c2', [STAGED], 1))
  expect(notices()).toEqual(['lint failed', 'Push failed'])
  rerender(status('c2', [{ ...STAGED, area: 'unstaged', indexOid: 'blob-old' }], 1))
  expect(notices()).toEqual(['lint failed', 'Push failed'])

  // The commit lands with one file still being edited, then the push does.
  rerender(status('c3', [{ ...STAGED, area: 'unstaged' }], 2))
  expect(notices()).toEqual([null, 'Push failed'])
  await waitFor(() => expect(operationStore.getState().draft).toBe(''))

  // A terminal checkout of a pushed branch and back; the branch name can change before the counts.
  const elsewhere = status('c0', [], 0, 'other')
  rerender(elsewhere)
  expect(notices()).toEqual([null, 'Push failed'])
  rerender({ ...elsewhere, branchName: 'main' })
  expect(notices()).toEqual([null, 'Push failed'])

  rerender(status('c3', [], 2))
  rerender(status('c3', [], 0))
  expect(notices()).toEqual([null, undefined])
})
