// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BulkDiscardResult } from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { createCreatePrIntentRunSnapshot } from '../review/create-pr-intent-run-snapshot'
import { useSourceControlBulkActions } from './use-bulk-actions'
import { useSourceControlDiscardConfirmation } from './use-discard-confirmation'

const git = vi.hoisted(() => ({ bulkStage: vi.fn() }))

vi.mock('@/runtime/source-control/git/runtime-git-working-tree-client', () => ({
  bulkStageRuntimeGitPaths: git.bulkStage
}))

const ENTRY: GitStatusEntry = { path: 'file.ts', status: 'modified', area: 'unstaged' }
const GROUPED = { unstaged: [ENTRY], staged: [], untracked: [] }
const SELECTED = new Set(['file'])
const ENTRIES_BY_KEY = new Map([['file', { key: 'file', area: 'unstaged' as const, entry: ENTRY }]])
const LOCAL = { kind: 'local' as const }
const clearSelection = vi.fn()
const refresh = vi.fn(async () => {})
const discardMany = vi.fn<(paths: string[]) => Promise<BulkDiscardResult>>()

beforeEach(() => vi.clearAllMocks())
afterEach(cleanup)

function renderPanel() {
  return renderHook(
    ({ worktreeId }) => {
      const bulk = useSourceControlBulkActions({
        selectedKeys: SELECTED,
        flatEntriesByKey: ENTRIES_BY_KEY,
        activeRepoTarget: LOCAL,
        activeWorktreeId: worktreeId,
        worktreePath: `/repo/${worktreeId}`,
        grouped: GROUPED,
        isStatusTruncated: false,
        clearSelection,
        refreshActiveGitStatusAfterMutation: refresh
      })
      const discard = useSourceControlDiscardConfirmation({
        activeRepoTarget: LOCAL,
        activeWorktreeId: worktreeId,
        worktreePath: `/repo/${worktreeId}`,
        grouped: GROUPED,
        isExecutingBulk: bulk.isExecutingBulk,
        bulkOperation: bulk.bulkOperation,
        discardMany,
        discardSingle: async () => {},
        refreshActiveGitStatusAfterMutation: refresh
      })
      return { bulk, discard }
    },
    { initialProps: { worktreeId: 'wt-a' } }
  )
}

type Panel = ReturnType<typeof renderPanel>['result']

function stageAll(panel: Panel): () => Promise<void> {
  const reply = Promise.withResolvers<void>()
  git.bulkStage.mockReturnValueOnce(reply.promise)
  act(() => void panel.current.bulk.handleStageAllPaths(['file.ts']))
  return () => act(async () => reply.resolve())
}

function discardAll(panel: Panel): () => Promise<void> {
  const reply = Promise.withResolvers<BulkDiscardResult>()
  discardMany.mockReturnValueOnce(reply.promise)
  act(() => panel.current.discard.requestDiscardAllInArea('unstaged'))
  act(() => panel.current.discard.confirmPendingDiscard())
  return () => act(async () => reply.resolve({ refused: [] }))
}

it.each([
  ['stage', stageAll],
  ['discard', discardAll]
])('ignores a bulk %s left running in another worktree', async (_name, start) => {
  const { result, rerender } = renderPanel()
  const finishA = start(result)
  expect(result.current.bulk.isExecutingBulk).toBe(true)

  rerender({ worktreeId: 'wt-b' })
  expect(result.current.bulk.isExecutingBulk).toBe(false)
  const finishB = start(result)
  await finishA()
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(clearSelection).not.toHaveBeenCalled()
  expect(result.current.bulk.isExecutingBulk).toBe(true)

  await finishB()
  expect(clearSelection).toHaveBeenCalledTimes(1)
  expect(result.current.bulk.isExecutingBulk).toBe(false)
})

it.each([
  ['stage', stageAll],
  ['discard', discardAll]
])('keeps a new selection when an old bulk %s ends after A to B to A', async (_name, start) => {
  const { result, rerender } = renderPanel()
  const finishOld = start(result)
  rerender({ worktreeId: 'wt-b' })
  rerender({ worktreeId: 'wt-a' })
  await finishOld()
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(clearSelection).not.toHaveBeenCalled()
  expect(result.current.bulk.isExecutingBulk).toBe(false)
})

it('does not let a Create PR run stage for a worktree the panel left', async () => {
  const { result, rerender } = renderPanel()
  const run = createCreatePrIntentRunSnapshot({
    initialEntries: [ENTRY],
    initialHead: 'head',
    initialUpstreamStatus: undefined,
    operationTarget: { worktreeId: 'wt-a', worktreePath: '/repo/wt-a', target: LOCAL },
    refreshGitStatusForCreatePrIntent: async () => null,
    runIsCurrent: () => true,
    bulkOperation: result.current.bulk.bulkOperation,
    token: {
      repoId: 'repo',
      worktreeId: 'wt-a',
      worktreePath: '/repo/wt-a',
      branch: 'feature',
      provider: 'github',
      baseRef: 'main',
      pinnedCopy: null,
      startedAt: 1
    }
  })
  rerender({ worktreeId: 'wt-b' })
  git.bulkStage.mockResolvedValueOnce(undefined)
  let staged: Promise<boolean> = Promise.resolve(true)
  act(() => {
    staged = run.stageLatestIntentPaths()
  })
  expect(git.bulkStage).toHaveBeenCalledTimes(1)
  expect(result.current.bulk.isExecutingBulk).toBe(false)
  await act(async () => void (await staged))

  const finishB = stageAll(result)
  const late = run.stageLatestIntentPaths()
  await act(async () => void (await late))
  expect(result.current.bulk.isExecutingBulk).toBe(true)
  await finishB()
  expect(clearSelection).toHaveBeenCalledTimes(1)
  expect(result.current.bulk.isExecutingBulk).toBe(false)
})
