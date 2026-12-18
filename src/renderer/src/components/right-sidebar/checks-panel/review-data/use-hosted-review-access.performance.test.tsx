// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { HostedReviewState } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'

const mocks = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('@/runtime/source-control/reviews/hosted-review-properties-client', async (original) => ({
  ...(await original<object>()),
  readHostedReviewProperties: mocks.read
}))

import { useHostedReviewAccess } from './use-hosted-review-access'

const repo: Repo = {
  id: 'repo-1',
  path: '/repo',
  displayName: 'repo',
  badgeColor: '#000',
  addedAt: 0,
  executionHostId: 'local'
}
const prRepo = { owner: 'base', repo: 'app' }

afterEach(() => {
  cleanup()
  mocks.read.mockReset()
})

it('reads access once per review state, never again for visibility toggles', async () => {
  mocks.read.mockResolvedValue({ canClose: true, canReopen: true, canChangeDraft: true })
  const initial: { state: HostedReviewState; visible: boolean } = { state: 'open', visible: true }
  const { rerender, result } = renderHook(
    ({ state, visible }: { state: HostedReviewState; visible: boolean }) =>
      useHostedReviewAccess(repo, { provider: 'github', number: 7, state }, prRepo, visible),
    { initialProps: initial }
  )
  await act(async () => {})
  expect(mocks.read).toHaveBeenCalledTimes(1)

  for (let i = 0; i < 10; i += 1) {
    rerender({ state: 'open', visible: false })
    rerender({ state: 'open', visible: true })
  }
  await act(async () => {})
  expect(mocks.read).toHaveBeenCalledTimes(1)

  rerender({ state: 'merged', visible: true })
  await act(async () => {})
  expect(mocks.read).toHaveBeenCalledTimes(2)

  act(() => result.current.reload())
  await act(async () => {})
  expect(mocks.read).toHaveBeenCalledTimes(3)
})

it('reports loading again while a failed access read is retried', async () => {
  mocks.read.mockRejectedValueOnce(new Error('offline'))
  const { result } = renderHook(() =>
    useHostedReviewAccess(repo, { provider: 'github', number: 7, state: 'open' }, prRepo, true)
  )
  await act(async () => {})
  expect([result.current.error, result.current.loading]).toEqual([true, false])
  mocks.read.mockReturnValueOnce(new Promise(() => {}))
  act(() => result.current.reload())
  expect([result.current.error, result.current.loading]).toEqual([false, true])
})
