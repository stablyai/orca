// @vitest-environment happy-dom

/**
 * Perf and race contract for useHostedReviewAccess (#71698):
 * guards bounded visibility-toggle reads, account isolation, originating-review callback binding,
 * and cold/warm setLabels races against in-flight reads.
 */

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { HostedReviewPropertiesResult } from '#shared/rpc-contract/source-control/hosted-review-params'
import type { HostedReviewState } from '#shared/source-control/hosted-review/hosted-review-contracts'
import {
  getHostedReviewPropertiesCacheKey,
  hostedReviewPropertiesCache
} from '@/runtime/source-control/reviews/hosted-review-properties-client'
import { useHostedReviewAccess } from './use-hosted-review-access'

const repo: Repo = {
  id: 'repo-1',
  path: '/repo',
  displayName: 'repo',
  badgeColor: '#000',
  addedAt: 0,
  executionHostId: 'local'
}
const aliceRepo: Repo = { ...repo, ghAccount: { host: 'github.com', user: 'alice' } }
const bobRepo: Repo = { ...repo, ghAccount: { host: 'github.com', user: 'bob' } }
const prRepo = { owner: 'base', repo: 'app' }
const runtimeCall = vi.fn()
const lbl = (name: string, color = '0e8a16') => [{ name, color }]
const openReview = (number = 7) => ({ provider: 'github' as const, number, state: 'open' as const })
const rev = (login: string, id: number, requested = false) => [
  { kind: 'user' as const, login, avatarUrl: '', id, requested, state: null }
]
const ghKey = (r: Repo, number: number) =>
  getHostedReviewPropertiesCacheKey(r, {
    provider: 'github',
    number,
    prRepo: { host: 'github.com', ...prRepo }
  })
const makeProps = (
  overrides: Partial<HostedReviewPropertiesResult> = {}
): HostedReviewPropertiesResult => ({
  canClose: true,
  canReopen: false,
  canChangeDraft: true,
  canEditLabels: true,
  labels: lbl('old', 'ededed'),
  canRequestReviewers: true,
  allowsMultipleReviewers: true,
  reviewers: rev('rev1', 11),
  ...overrides
})
const ok = (overrides?: Partial<HostedReviewPropertiesResult>, id = '1') => ({
  id,
  ok: true,
  result: makeProps(overrides)
})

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
  runtimeCall.mockResolvedValue(ok({ canReopen: true }))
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
  runtimeCall
    .mockResolvedValueOnce(ok({ canClose: true }, '1'))
    .mockResolvedValueOnce(ok({ canClose: false }, '2'))
  const review = openReview()
  const { rerender, result } = renderHook(
    ({ r }: { r: Repo }) => useHostedReviewAccess(r, review, prRepo, true),
    { initialProps: { r: aliceRepo } }
  )
  await act(async () => {})
  expect([runtimeCall.mock.calls.length, result.current.access]).toEqual([
    1,
    expect.objectContaining({ canClose: true })
  ])
  rerender({ r: bobRepo })
  await act(async () => {})
  expect([runtimeCall.mock.calls.length, result.current.access]).toEqual([
    2,
    expect.objectContaining({ canClose: false })
  ])
  rerender({ r: aliceRepo })
  await act(async () => {})
  expect([runtimeCall.mock.calls.length, result.current.access]).toEqual([
    2,
    expect.objectContaining({ canClose: true })
  ])
})

it('binds setLabels and reload to the originating review and account after switching the hook to another review', async () => {
  runtimeCall
    .mockResolvedValueOnce(ok({ labels: lbl('a-old', 'ededed') }, '1'))
    .mockResolvedValueOnce(ok({ labels: lbl('b-initial', '111111') }, '2'))
    .mockResolvedValueOnce(ok({ canChangeDraft: false, labels: lbl('a-reloaded') }, '3'))
  const { rerender, result } = renderHook(
    ({ r, number }: { r: Repo; number: number }) =>
      useHostedReviewAccess(r, openReview(number), prRepo, true),
    { initialProps: { r: aliceRepo, number: 7 } }
  )
  await act(async () => {})
  const { setLabels: saveLabelsA, reload: reloadA } = result.current

  rerender({ r: bobRepo, number: 99 })
  await act(async () => {})
  expect(result.current.access).toMatchObject({ labels: lbl('b-initial', '111111') })

  act(() => saveLabelsA(lbl('a-saved')))
  expect(result.current.access).toMatchObject({ labels: lbl('b-initial', '111111') })
  const keyA = ghKey(aliceRepo, 7)
  expect(hostedReviewPropertiesCache.get(keyA)?.access).toMatchObject({ labels: lbl('a-saved') })

  act(() => reloadA())
  await act(async () => {})
  expect(runtimeCall).toHaveBeenCalledTimes(3)
  expect(runtimeCall).toHaveBeenLastCalledWith(
    expect.objectContaining({
      method: 'hostedReview.properties',
      params: expect.objectContaining({ target: expect.objectContaining({ number: 7 }) })
    })
  )
  expect(result.current.access).toMatchObject({ labels: lbl('b-initial', '111111') })
  expect(hostedReviewPropertiesCache.get(keyA)?.access).toMatchObject({
    canChangeDraft: false,
    labels: lbl('a-reloaded')
  })
})

it('retires an in-flight read when setLabels folds a confirmed label save', async () => {
  runtimeCall.mockResolvedValueOnce(ok(undefined, '1'))
  const { result } = renderHook(() =>
    useHostedReviewAccess(repo, { provider: 'github', number: 7, state: 'open' }, prRepo, true)
  )
  await act(async () => {})
  const inFlight = Promise.withResolvers<unknown>()
  runtimeCall.mockReturnValueOnce(inFlight.promise)
  act(() => result.current.reload())
  act(() => result.current.setLabels(lbl('saved')))
  expect(result.current.access).toMatchObject({ labels: lbl('saved') })
  await act(async () => {
    inFlight.resolve(ok({ labels: lbl('stale-before-save', 'd73a4a') }, '2'))
    await Promise.resolve()
  })
  expect(result.current.access).toMatchObject({ labels: lbl('saved') })
})

it('starts a replacement read instead of stalling when setLabels runs during a cold read', async () => {
  const coldRead = Promise.withResolvers<unknown>()
  const replacementRead = Promise.withResolvers<unknown>()
  runtimeCall.mockReturnValueOnce(coldRead.promise).mockReturnValueOnce(replacementRead.promise)
  const { result } = renderHook(() =>
    useHostedReviewAccess(repo, { provider: 'github', number: 7, state: 'open' }, prRepo, true)
  )
  await act(async () => {})
  expect([
    runtimeCall.mock.calls.length,
    result.current.access,
    result.current.error,
    result.current.loading
  ]).toEqual([1, null, false, true])

  act(() => result.current.setLabels(lbl('saved')))
  await act(async () => {})
  expect(runtimeCall).toHaveBeenCalledTimes(2)

  await act(async () => {
    coldRead.resolve(ok({ labels: lbl('stale-cold', 'd73a4a') }, '1'))
    await Promise.resolve()
  })
  expect([result.current.access, result.current.error, result.current.loading]).toEqual([
    null,
    false,
    true
  ])

  await act(async () => {
    replacementRead.resolve(ok({ labels: lbl('saved') }, '2'))
    await Promise.resolve()
  })
  expect([result.current.error, result.current.loading]).toEqual([false, false])
  expect(result.current.access).toMatchObject({ labels: lbl('saved') })
})

it('preserves saved labels and revalidates v2 when setLabels races a pending warm v1->v2 read', async () => {
  const v2Initial = Promise.withResolvers<unknown>()
  const v2Replacement = Promise.withResolvers<unknown>()
  const v2Revisit = Promise.withResolvers<unknown>()
  runtimeCall
    .mockResolvedValueOnce(ok({ canChangeDraft: true, reviewers: rev('v1-rev', 1) }, '1'))
    .mockReturnValueOnce(v2Initial.promise)
    .mockReturnValueOnce(v2Replacement.promise)
    .mockReturnValueOnce(v2Revisit.promise)

  type Props = { state: HostedReviewState; updatedAt: string; visible: boolean }
  const initialProps: Props = { state: 'open', updatedAt: 't1', visible: true }
  const { rerender, result } = renderHook(
    ({ state, updatedAt, visible }: Props) =>
      useHostedReviewAccess(
        repo,
        { provider: 'github', number: 7, state, updatedAt },
        prRepo,
        visible
      ),
    { initialProps }
  )
  await act(async () => {})
  rerender({ state: 'draft', updatedAt: 't2', visible: true })
  await act(async () => {})
  expect(runtimeCall).toHaveBeenCalledTimes(2)

  const key = ghKey(repo, 7)
  act(() => result.current.setLabels(lbl('saved')))
  expect(result.current.access).toMatchObject({ labels: lbl('saved') })
  expect(hostedReviewPropertiesCache.get(key)?.reviewVersion).toBe('["open","t1",""]')
  await act(async () => {})
  expect(runtimeCall).toHaveBeenCalledTimes(3)

  await act(async () => {
    v2Initial.resolve(ok({ canChangeDraft: false, labels: lbl('stale-v2', 'd73a4a') }, '2'))
    await Promise.resolve()
  })
  expect(result.current.access).toMatchObject({ labels: lbl('saved') })

  // Hiding and saving while v2Replacement is pending must still revalidate on revisit instead of reusing v1 as v2.
  const saveBeforeHide = result.current.setLabels
  rerender({ state: 'draft', updatedAt: 't2', visible: false })
  act(() => saveBeforeHide(lbl('saved-hidden')))
  expect(hostedReviewPropertiesCache.get(key)?.reviewVersion).toBe('["open","t1",""]')
  rerender({ state: 'draft', updatedAt: 't2', visible: true })
  await act(async () => {})
  expect(runtimeCall).toHaveBeenCalledTimes(4)

  await act(async () => {
    v2Revisit.resolve(
      ok(
        { canChangeDraft: false, labels: lbl('saved-hidden'), reviewers: rev('v2-rev', 2, true) },
        '4'
      )
    )
    await Promise.resolve()
  })
  expect(result.current.access).toMatchObject({
    canChangeDraft: false,
    labels: lbl('saved-hidden'),
    reviewers: [expect.objectContaining({ login: 'v2-rev' })]
  })
  expect(hostedReviewPropertiesCache.get(key)?.reviewVersion).toBe('["draft","t2",""]')
})
