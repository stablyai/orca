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
const openReview = (number = 7, updatedAt?: string) => ({
  provider: 'github' as const,
  number,
  state: 'open' as const,
  ...(updatedAt ? { updatedAt } : {})
})
const rev = (login: string, id: number, requested = false) => [
  { kind: 'user' as const, login, avatarUrl: '', id, requested, state: null }
]
const defer = () => Promise.withResolvers<unknown>()
const flush = () => act(async () => {})
const mountAccess = (updatedAt?: string) =>
  renderHook(() => useHostedReviewAccess(repo, openReview(7, updatedAt), prRepo, true))
const settle = (d: PromiseWithResolvers<unknown>, v: unknown) =>
  act(async () => {
    d.resolve(v)
    await Promise.resolve()
  })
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
  await flush()
  expect(runtimeCall).toHaveBeenCalledTimes(1)
  for (let i = 0; i < 10; i += 1) {
    rerender({ state: 'open', visible: false })
    rerender({ state: 'open', visible: true })
  }
  await flush()
  expect(runtimeCall).toHaveBeenCalledTimes(1)
  rerender({ state: 'merged', visible: true })
  await flush()
  expect(runtimeCall).toHaveBeenCalledTimes(2)
  act(() => result.current.reload())
  await flush()
  expect(runtimeCall).toHaveBeenCalledTimes(3)
})

it('reports loading again while a failed access read is retried', async () => {
  runtimeCall.mockRejectedValueOnce(new Error('offline'))
  const { result } = mountAccess()
  await flush()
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
  await flush()
  expect(runtimeCall).toHaveBeenCalledTimes(1)
  expect(result.current.access).toMatchObject({ canClose: true })
  rerender({ r: bobRepo })
  await flush()
  expect(runtimeCall).toHaveBeenCalledTimes(2)
  expect(result.current.access).toMatchObject({ canClose: false })
  rerender({ r: aliceRepo })
  await flush()
  expect(runtimeCall).toHaveBeenCalledTimes(2)
  expect(result.current.access).toMatchObject({ canClose: true })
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
  await flush()
  const { setLabels: saveLabelsA, reload: reloadA } = result.current

  rerender({ r: bobRepo, number: 99 })
  await flush()
  expect(result.current.access).toMatchObject({ labels: lbl('b-initial', '111111') })

  act(() => saveLabelsA(lbl('a-saved')))
  expect(result.current.access).toMatchObject({ labels: lbl('b-initial', '111111') })
  const keyA = ghKey(aliceRepo, 7)
  expect(hostedReviewPropertiesCache.get(keyA)?.access).toMatchObject({ labels: lbl('a-saved') })

  act(() => reloadA())
  await flush()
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
  const { result } = mountAccess()
  await flush()
  const inFlight = defer()
  runtimeCall.mockReturnValueOnce(inFlight.promise)
  act(() => result.current.reload())
  act(() => result.current.setLabels(lbl('saved')))
  expect(result.current.access).toMatchObject({ labels: lbl('saved') })
  await settle(inFlight, ok({ labels: lbl('stale-before-save', 'd73a4a') }, '2'))
  expect(result.current.access).toMatchObject({ labels: lbl('saved') })
})

it('starts a replacement read instead of stalling when setLabels runs during a cold read', async () => {
  const [coldRead, replacementRead] = [defer(), defer()]
  runtimeCall.mockReturnValueOnce(coldRead.promise).mockReturnValueOnce(replacementRead.promise)
  const { result } = mountAccess()
  await flush()
  expect(runtimeCall).toHaveBeenCalledTimes(1)
  expect(result.current).toMatchObject({ access: null, error: false, loading: true })

  act(() => result.current.setLabels(lbl('saved')))
  await flush()
  expect(runtimeCall).toHaveBeenCalledTimes(2)

  await settle(coldRead, ok({ labels: lbl('stale-cold', 'd73a4a') }, '1'))
  expect(result.current).toMatchObject({ access: null, error: false, loading: true })

  await settle(replacementRead, ok({ labels: lbl('saved') }, '2'))
  expect(result.current).toMatchObject({
    error: false,
    loading: false,
    access: expect.objectContaining({ labels: lbl('saved') })
  })
})

it('preserves saved labels and revalidates v2 when setLabels races a pending warm v1->v2 read', async () => {
  const [v2Initial, v2Replacement, v2Revisit] = [defer(), defer(), defer()]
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
  await flush()
  rerender({ state: 'draft', updatedAt: 't2', visible: true })
  await flush()
  expect(runtimeCall).toHaveBeenCalledTimes(2)

  const key = ghKey(repo, 7)
  act(() => result.current.setLabels(lbl('saved')))
  expect(result.current.access).toMatchObject({ labels: lbl('saved') })
  expect(hostedReviewPropertiesCache.get(key)?.reviewVersion).toBe('["open","t1",""]')
  await flush()
  expect(runtimeCall).toHaveBeenCalledTimes(3)

  await settle(v2Initial, ok({ canChangeDraft: false, labels: lbl('stale-v2', 'd73a4a') }, '2'))
  expect(result.current.access).toMatchObject({ labels: lbl('saved') })

  // Hiding and saving while v2Replacement is pending must still revalidate on revisit instead of reusing v1 as v2.
  const saveBeforeHide = result.current.setLabels
  rerender({ state: 'draft', updatedAt: 't2', visible: false })
  act(() => saveBeforeHide(lbl('saved-hidden')))
  expect(hostedReviewPropertiesCache.get(key)?.reviewVersion).toBe('["open","t1",""]')
  rerender({ state: 'draft', updatedAt: 't2', visible: true })
  await flush()
  expect(runtimeCall).toHaveBeenCalledTimes(4)

  const expected = {
    canChangeDraft: false,
    labels: lbl('saved-hidden'),
    reviewers: rev('v2-rev', 2, true)
  }
  await settle(v2Revisit, ok(expected, '4'))
  expect(result.current.access).toMatchObject({
    canChangeDraft: false,
    labels: lbl('saved-hidden'),
    reviewers: [expect.objectContaining({ login: 'v2-rev' })]
  })
  expect(hostedReviewPropertiesCache.get(key)?.reviewVersion).toBe('["draft","t2",""]')
})

it('settles without ping-ponging when two visible hooks share a key at different updatedAt stamps', async () => {
  const pendingReads: PromiseWithResolvers<unknown>[] = []
  runtimeCall.mockImplementation(() => {
    const d = defer()
    pendingReads.push(d)
    return d.promise
  })
  const key = ghKey(repo, 7)
  const first = mountAccess('t1')
  await flush()
  expect(runtimeCall).toHaveBeenCalledTimes(1)
  await settle(pendingReads[0], ok({ labels: lbl('from-t1') }, '1'))

  const second = mountAccess('t2')
  await flush()
  expect(runtimeCall).toHaveBeenCalledTimes(2)
  await settle(pendingReads[1], ok({ labels: lbl('from-t2') }, '2'))
  await flush()
  expect(runtimeCall).toHaveBeenCalledTimes(2)
  expect(hostedReviewPropertiesCache.get(key)?.pending).toBeUndefined()
  for (const h of [first, second]) {
    expect(h.result.current).toMatchObject({
      loading: false,
      access: expect.objectContaining({ labels: lbl('from-t2') })
    })
  }

  cleanup()
  hostedReviewPropertiesCache.clear()
  runtimeCall.mockClear()
  pendingReads.length = 0

  // Same-version control finishes at 1 call with zero pending.
  mountAccess('t1')
  await flush()
  await settle(pendingReads[0], ok({ labels: lbl('same-t1') }, '3'))
  const c2 = mountAccess('t1')
  await flush()
  expect(runtimeCall).toHaveBeenCalledTimes(1)
  expect(hostedReviewPropertiesCache.get(key)?.pending).toBeUndefined()
  expect(c2.result.current.access).toMatchObject({ labels: lbl('same-t1') })
})
