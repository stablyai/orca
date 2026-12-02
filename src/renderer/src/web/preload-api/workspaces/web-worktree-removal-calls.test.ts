import { beforeEach, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ callRuntimeResult: vi.fn() }))
vi.mock('../../runtime/client/web-runtime-calls', () => ({
  callRuntimeResult: calls.callRuntimeResult
}))
vi.mock('../../runtime/client/web-runtime-session', () => ({
  invalidateRuntimeWorktreeCaches: vi.fn()
}))

import { createWebWorktreeRemovalCalls } from './web-worktree-removal-calls'

beforeEach(() => {
  calls.callRuntimeResult.mockReset()
  calls.callRuntimeResult.mockResolvedValue({})
})

it.each([
  ['the explicit waiver', true, { allowFailedArchiveHook: true }],
  ['no waiver', false, {}],
  ['an omitted waiver', undefined, {}]
])('forwards %s from a web Delete Anyway', async (_name, allowFailedArchiveHook, waiver) => {
  const remove = createWebWorktreeRemovalCalls().remove!
  await remove({
    worktreeId: 'repo1::/repo1-feature',
    force: false,
    allowUnverifiedPtyStop: false,
    skipArchive: false,
    ...(allowFailedArchiveHook === undefined ? {} : { allowFailedArchiveHook })
  })
  expect(calls.callRuntimeResult).toHaveBeenCalledWith(
    'worktree.rm',
    {
      worktree: 'id:repo1::/repo1-feature',
      force: false,
      allowUnverifiedPtyStop: false,
      runHooks: true,
      ...waiver
    },
    expect.any(Number)
  )
})
