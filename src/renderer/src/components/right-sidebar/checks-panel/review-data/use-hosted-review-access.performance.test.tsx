// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { HostedReviewState } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { hostedReviewPropertiesCache } from '@/runtime/source-control/reviews/hosted-review-properties-client'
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
const runtimeCall = vi.fn()

beforeEach(() => {
  hostedReviewPropertiesCache.clear()
  runtimeCall.mockReset()
  vi.stubGlobal('api', { ...window.api, runtime: { call: runtimeCall } })
})

afterEach(() => {
  cleanup()
  hostedReviewPropertiesCache.clear()
  vi.unstubAllGlobals()
})

it('reads access once per review state, never again for visibility toggles', async () => {
  runtimeCall.mockResolvedValue({
    id: '1',
    ok: true,
    result: { canClose: true, canReopen: true, canChangeDraft: true }
  })
  const initial: { state: HostedReviewState; visible: boolean } = { state: 'open', visible: true }
  const { rerender, result } = renderHook(
    ({ state, visible }: { state: HostedReviewState; visible: boolean }) =>
      useHostedReviewAccess(repo, { provider: 'github', number: 7, state }, prRepo, visible),
    { initialProps: initial }
  )
  await act(async () => {})
  expect(runtimeCall).toHaveBeenCalledTimes(1)

  for (let i = 0; i < 10; i += 1) {
    rerender({ state: 'open', visible: false })
    rerender({ state: 'open', visible: true })
  }
  await act(async () => {})
  expect(runtimeCall).toHaveBeenCalledTimes(1)

  rerender({ state: 'merged', visible: true })
  await act(async () => {})
  expect(runtimeCall).toHaveBeenCalledTimes(2)

  act(() => result.current.reload())
  await act(async () => {})
  expect(runtimeCall).toHaveBeenCalledTimes(3)
})

it('reports loading again while a failed access read is retried', async () => {
  runtimeCall.mockRejectedValueOnce(new Error('offline'))
  const { result } = renderHook(() =>
    useHostedReviewAccess(repo, { provider: 'github', number: 7, state: 'open' }, prRepo, true)
  )
  await act(async () => {})
  expect([result.current.error, result.current.loading]).toEqual([true, false])
  runtimeCall.mockReturnValueOnce(new Promise(() => {}))
  act(() => result.current.reload())
  expect([result.current.error, result.current.loading]).toEqual([false, true])
})

it('isolates cached properties per GitHub account binding so switched accounts never share permissions', async () => {
  const aliceRepo: Repo = { ...repo, ghAccount: { host: 'github.com', user: 'alice' } }
  const bobRepo: Repo = { ...repo, ghAccount: { host: 'github.com', user: 'bob' } }
  runtimeCall
    .mockResolvedValueOnce({
      id: '1',
      ok: true,
      result: { canClose: true, canReopen: true, canChangeDraft: true }
    })
    .mockResolvedValueOnce({
      id: '2',
      ok: true,
      result: { canClose: false, canReopen: false, canChangeDraft: false }
    })

  const review: { provider: 'github'; number: number; state: HostedReviewState } = {
    provider: 'github',
    number: 7,
    state: 'open'
  }
  const { rerender, result } = renderHook(
    ({ currentRepo }: { currentRepo: Repo }) =>
      useHostedReviewAccess(currentRepo, review, prRepo, true),
    { initialProps: { currentRepo: aliceRepo } }
  )
  await act(async () => {})
  expect(runtimeCall).toHaveBeenCalledTimes(1)
  expect(result.current.access).toMatchObject({ canClose: true })

  // Switching to bob must not reuse alice's cached permissions.
  rerender({ currentRepo: bobRepo })
  await act(async () => {})
  expect(runtimeCall).toHaveBeenCalledTimes(2)
  expect(result.current.access).toMatchObject({ canClose: false })

  // Returning to alice hits alice's own cached entry with 0 extra reads.
  rerender({ currentRepo: aliceRepo })
  await act(async () => {})
  expect(runtimeCall).toHaveBeenCalledTimes(2)
  expect(result.current.access).toMatchObject({ canClose: true })
})
