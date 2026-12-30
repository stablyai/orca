import { expect, it, vi } from 'vitest'

vi.mock('@/store', () => ({ useAppStore: { getState: () => ({}) } }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))

import { workspaceCleanupApplyResultCopy } from './workspace-cleanup-apply-result'

const done = { status: 'done', deleted: 2, freedBytes: 0, kept: 0 } as const

it('promises further deletions only when scheduled runs may delete', () => {
  expect(workspaceCleanupApplyResultCopy(done, true, true)?.description).toBe(
    'Orca will keep deleting workspaces that match your cleanup rules.'
  )
  const listing =
    'Scheduled runs only list matching workspaces until you turn on "Let scheduled cleanup delete workspaces".'
  expect(workspaceCleanupApplyResultCopy(done, true, false)?.description).toBe(listing)
  expect(workspaceCleanupApplyResultCopy({ ...done, kept: 1 }, true, false)?.description).toContain(
    listing
  )
})

it('promises a retry after an error only when scheduled runs may delete', () => {
  const failed = { ...done, error: 'boom' }
  expect(workspaceCleanupApplyResultCopy(failed, true, true)?.description).toContain('next run')
  for (const deleted of [0, 2]) {
    const copy = workspaceCleanupApplyResultCopy({ ...failed, deleted }, true, false)
    expect(copy?.error).toBe(true)
    expect(copy?.description).not.toContain('next run')
    expect(copy?.description).toContain('Scheduled runs only list matching workspaces')
  }
})
