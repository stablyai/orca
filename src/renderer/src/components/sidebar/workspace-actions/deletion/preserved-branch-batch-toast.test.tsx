// Retry state machine: Sonner merges same-id toasts and keeps buttons live while exiting.
import { isValidElement } from 'react'
import { expect, it, vi } from 'vitest'
import type { PreservedBranchFailureEntry } from './preserved-branch-failure-rows'

const mocks = vi.hoisted(() => ({
  toast: { loading: vi.fn(), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
  forceDeletePreservedBranch: vi.fn()
}))
vi.mock('sonner', () => ({ toast: mocks.toast }))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({ forceDeletePreservedBranch: mocks.forceDeletePreservedBranch })
  }
}))

import { forceDeletePreservedBranchBatch } from './preserved-branch-batch-toast'

type FailureListProps = { failures: readonly PreservedBranchFailureEntry[]; onRetry: () => void }

function failureToast(call: number): { id: unknown; list: FailureListProps } {
  const options = mocks.toast.error.mock.calls[call]?.[1]
  if (!isValidElement<FailureListProps>(options?.description)) {
    throw new Error('expected a failure list')
  }
  return { id: options.id, list: options.description.props }
}

it('retries every failure once, under a fresh toast id, after dismissing the stale toast', async () => {
  const branches = ['kept', 'f0', 'f1', 'f2', 'f3', 'f4', 'f5'].map((branchName) => ({
    worktreeId: `repo1::/tmp/${branchName}`,
    branchName,
    expectedHead: 'h'
  }))
  mocks.forceDeletePreservedBranch.mockImplementation(async (_worktreeId, branchName: string) =>
    branchName === 'kept'
      ? { ok: true }
      : { ok: false, error: 'fatal', detail: 'fatal', refusalCode: null }
  )

  await forceDeletePreservedBranchBatch(branches)
  const firstId = mocks.toast.loading.mock.calls[0][1].id
  const first = failureToast(0)
  expect(first.id).toBe(firstId)
  expect(first.list.failures.map(({ branchName }) => branchName)).toEqual([
    'f0',
    'f1',
    'f2',
    'f3',
    'f4',
    'f5'
  ])

  mocks.forceDeletePreservedBranch.mockClear()
  first.list.onRetry()
  first.list.onRetry()
  expect(mocks.toast.dismiss.mock.calls).toEqual([[firstId]])
  await vi.waitFor(() => expect(mocks.toast.error).toHaveBeenCalledTimes(2))

  expect(mocks.forceDeletePreservedBranch.mock.calls.map((call) => call[1])).toEqual([
    'f0',
    'f1',
    'f2',
    'f3',
    'f4',
    'f5'
  ])
  const retryId = mocks.toast.loading.mock.calls[1][1].id
  expect(retryId).not.toBe(firstId)
  expect(failureToast(1).id).toBe(retryId)
})
