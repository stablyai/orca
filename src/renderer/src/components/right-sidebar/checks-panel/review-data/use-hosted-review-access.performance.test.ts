// @vitest-environment happy-dom

// #71698: saved permissions must never cross accounts, lose a saved change or multiply provider reads.
import { renderHook } from '@testing-library/react'
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkItemDetailsReread } from '@/components/github-item-dialog/load-item-details/use-work-item-details-reread'
import {
  getWorkItemDetailsCacheKey,
  touchWorkItemDetailsCache,
  workItemDetailsCache
} from '@/lib/work-items/github/work-item-details-cache'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store/index'
import type { Repo } from '#shared/repository/repo-types'
import type { HostedReviewPropertiesResult } from '#shared/rpc-contract/source-control/hosted-review-params'
import { wrapIo } from '#shared/testing/operation-count.test-support'
import { checkReads, makeDetails, makePR, REPO } from '../pull-request-sidebar-details.test-harness'
import { refreshGitHubSidebarCaches } from '../refresh/hosted-review-manual-refresh'
import { hostedReviewAccessCache } from './hosted-review-access-cache'
import { refreshVisibleHostedReviewAccess, useHostedReviewAccess } from './use-hosted-review-access'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

type Review = NonNullable<Parameters<typeof useHostedReviewAccess>[1]>
type Snap = { current: ReturnType<typeof useHostedReviewAccess> | null }
type View = { repo?: Repo; review?: Review; visible?: boolean; snap?: Snap }

const BUG = { name: 'bug', color: 'ff0000' }
const ACCESS: HostedReviewPropertiesResult = {
  labels: [],
  canClose: true,
  canReopen: true,
  canChangeDraft: true,
  canEditLabels: true,
  canRequestReviewers: true,
  allowsMultipleReviewers: true
}
const PR: Review = { ...makePR(42), provider: 'github' }
const MR: Review = {
  ...PR,
  url: 'https://gitlab.com/acme/app/-/merge_requests/42',
  provider: 'gitlab',
  prRepo: undefined,
  gitlabProject: { host: 'gitlab.com', path: 'acme/app' }
}
const PUSHED: Review = { ...PR, headSha: 'sha-42-v2', updatedAt: '2026-12-16T10:05:00Z' }
const CHANGED = { repoPath: REPO.path, repoId: REPO.id, type: 'pr' as const, number: 42 }
// Each store listens once per window, so its listener outlives a test.
const otherWindow: ((change: typeof CHANGED) => void)[] = []
const initialStore = useAppStore.getState()

function Probe({ repo = REPO, review = PR, visible = true, snap }: View): null {
  const result = useHostedReviewAccess(repo, review, visible)
  if (snap) {
    snap.current = result
  }
  return null
}

describe('useHostedReviewAccess', () => {
  let root: Root
  let snap: Snap
  const read = vi.fn<(params: unknown) => Promise<HostedReviewPropertiesResult>>()
  const tick = () => act(async () => vi.advanceTimersByTimeAsync(10))
  const show = async (...views: View[]) => {
    act(() =>
      root.render(createElement(Fragment, null, ...views.map((view) => createElement(Probe, view))))
    )
    await tick()
  }
  const hold = () => {
    const held = Promise.withResolvers<HostedReviewPropertiesResult>()
    read.mockReturnValueOnce(held.promise)
    return held
  }
  const labels = () => {
    const access = snap.current?.access
    return access && access !== 'legacy' ? access.labels?.map(({ name }) => name) : access
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-16T12:00:00Z'))
    read.mockReset().mockImplementation(async () => ACCESS)
    const call = wrapIo('rpc', async ({ params }: { params: unknown }) => ({
      id: '1',
      ok: true,
      result: await read(params)
    }))
    vi.stubGlobal('api', {
      ...window.api,
      gh: {
        ...window.api?.gh,
        onWorkItemMutated: (notify: (typeof otherWindow)[number]) => {
          otherWindow.push(notify)
          return () => {}
        }
      },
      runtime: { ...window.api?.runtime, call }
    })
    useAppStore.setState({ ...initialStore, repos: [REPO] }, true)
    hostedReviewAccessCache.clear()
    workItemDetailsCache.clear()
    snap = { current: null }
    root = createRoot(document.createElement('div'))
  })

  afterEach(() => {
    act(() => root.unmount())
    clearRuntimeCompatibilityCache()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it.each([PR, MR])('reads $provider once across visits, hiding and window resume', (review) =>
    checkReads(1, async (visits) => {
      hostedReviewAccessCache.clear()
      for (let i = 0; i < visits; i += 1) {
        await show({ review, snap })
        expect(labels()).toEqual([])
        await show({ review, snap, visible: false })
        act(() => useAppStore.getState().refreshAllGitHub())
        await show()
      }
    })
  )

  it('shares one read between views and never lets an older copy restart it', () =>
    checkReads(2, async (views) => {
      hostedReviewAccessCache.clear()
      await show({ snap })
      const older = Array.from({ length: views }, () => ({}))
      await show({ snap, review: PUSHED }, ...older)
      await show({ snap, review: PUSHED }, ...older, {})
      expect(snap.current).toMatchObject({ loading: false, error: false })
    }))

  it('keeps 50 reviews and re-reads one after five minutes', async () => {
    for (let number = 1; number <= 60; number += 1) {
      await show({ review: { ...PR, number } })
    }
    expect(hostedReviewAccessCache.size).toBe(50)
    await show()
    await show({ review: { ...PR, number: 60 } })
    expect(read).toHaveBeenCalledTimes(60)
    await show()
    vi.setSystemTime(Date.now() + 300_001)
    await show({ review: { ...PR, number: 60 } })
    expect(read).toHaveBeenCalledTimes(61)
  })

  it('never saves one account’s permissions for another when the account changes mid-read', async () => {
    const as = (user: string) => ({ ...REPO, ghAccount: { host: 'github.com', user } })
    useAppStore.setState({ repos: [as('alice')] })
    const late = hold()
    await show({ repo: as('alice'), snap })
    act(() => useAppStore.setState({ repos: [as('bob')] }))
    await act(async () => late.resolve({ ...ACCESS, author: 'seen by bob' }))
    await show({ repo: as('bob'), snap })
    expect(read).toHaveBeenCalledTimes(2)
    act(() => useAppStore.setState({ repos: [as('alice')] }))
    await show({ repo: as('alice'), snap })
    expect(read).toHaveBeenCalledTimes(3)
    expect(snap.current?.access).toEqual(ACCESS)
  })

  it.each([
    ['account', { ghAccount: { host: 'github.com', user: 'bob' } }],
    ['folder', { path: '/workspace/other' }]
  ])('reads again when the %s changes and comes back mid-read', async (_, other) => {
    const repo = { ...REPO, ghAccount: { host: 'github.com', user: 'alice' } }
    useAppStore.setState({ repos: [repo] })
    const late = hold()
    await show({ repo, snap })
    act(() => useAppStore.setState({ repos: [{ ...repo, ...other }] }))
    act(() => useAppStore.setState({ repos: [repo] }))
    await act(async () => late.resolve({ ...ACCESS, canClose: false }))
    await tick()
    expect(read).toHaveBeenCalledTimes(2)
    expect(snap.current).toMatchObject({ access: ACCESS, error: false })
  })

  it.each(['on screen', 'hidden'])(
    'keeps labels saved during a read with the view %s, then reads once more',
    async (view) => {
      const visible = view === 'on screen'
      await show({ snap })
      const late = hold()
      await show({ snap, review: PUSHED })
      await show({ snap, review: PUSHED, visible })
      read.mockResolvedValue({ ...ACCESS, labels: [BUG] })
      await act(async () => snap.current?.setLabels([BUG]))
      await act(async () => late.resolve(ACCESS))
      await show({ snap, review: PUSHED, visible })
      expect(labels()).toEqual(['bug'])
      expect(read).toHaveBeenCalledTimes(visible ? 3 : 2)
      await show({ snap, review: PUSHED })
      expect(read).toHaveBeenCalledTimes(3)
      expect(labels()).toEqual(['bug'])
    }
  )

  it('keeps a late save with its own review after switching', async () => {
    await show({ snap })
    const save = snap.current?.setLabels
    await show({ snap, review: { ...PR, number: 7 } })
    act(() => save?.([BUG]))
    expect(labels()).toEqual([])
    await show({ snap })
    expect(labels()).toEqual(['bug'])
    expect(read).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['this window', false],
    ['this window', true],
    ['this window, known only on a paired computer', false],
    ['another window', false],
    ['another window', true]
  ])('reads again after a change in %s (read running: %s)', async (where, running) => {
    const late = running ? hold() : null
    await show({ snap })
    await show()
    if (where === 'another window') {
      otherWindow.forEach((notify) => notify(CHANGED))
    } else {
      const repoPath = where === 'this window' ? REPO.path : ''
      const key = getWorkItemDetailsCacheKey({
        ...CHANGED,
        repoPath,
        issueSourcePreference: undefined
      })
      touchWorkItemDetailsCache(key, { details: makeDetails(makePR(42)), fetchedAt: Date.now() })
      const page = renderHook(() =>
        useWorkItemDetailsReread({
          workItem: { ...makeDetails(makePR(42)).item, repoId: REPO.id },
          repoPath: repoPath || null,
          effectiveRepoId: REPO.id,
          detailsCacheKey: key,
          wakeOnOpen: false,
          openAct: undefined
        })
      )
      act(() => page.result.current.invalidateCurrentDetailsCache())
      page.unmount()
      expect(workItemDetailsCache.get(key)?.rereadOwed).toBe(true)
    }
    await act(async () => late?.resolve(ACCESS))
    read.mockResolvedValue({ ...ACCESS, canClose: false })
    await show({ snap })
    expect(read).toHaveBeenCalledTimes(2)
    expect(snap.current?.access).toMatchObject({ canClose: false })
  })

  it.each([10, 100])('reads each of %d reviews on screen once', async (size) => {
    // Throws, because a regression here reads forever and would hang instead of failing.
    function LimitedProbe(view: View): null {
      if (read.mock.calls.length > size * 2) {
        throw new Error(`read ${size} reviews more than twice`)
      }
      return Probe(view)
    }
    const views = Array.from({ length: size }, (_, index) =>
      createElement(LimitedProbe, { key: index, review: { ...PR, number: index + 1 } })
    )
    for (let shown = 1; shown <= size; shown += 1) {
      act(() => root.render(createElement(Fragment, null, ...views.slice(0, shown))))
      await tick()
    }
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    expect(read).toHaveBeenCalledTimes(size)
    await show()
    await show({ review: { ...PR, number: 101 } })
    expect(hostedReviewAccessCache.size).toBe(Math.min(size + 1, 50))
  })

  it('keeps known permissions after a failed read and retries only on the next visit', async () => {
    await show({ snap })
    read.mockRejectedValueOnce(new Error('offline'))
    await show({ snap, review: PUSHED })
    await act(async () => snap.current?.setLabels([BUG]))
    await show({ snap, review: { ...PUSHED } })
    expect([labels(), snap.current?.error, read.mock.calls.length]).toEqual([['bug'], true, 2])
    await show()
    await show({ snap, review: PUSHED })
    expect([labels(), snap.current?.error, read.mock.calls.length]).toEqual([[], false, 3])
  })

  it('asks an older server again on the next visit, so an upgrade is noticed', async () => {
    const repo: Repo = { ...REPO, executionHostId: 'runtime:paired' }
    const older = createCompatibleRuntimeStatusResponse('old-runtime')
    older.result.capabilities = []
    let status = older
    const call = async ({ method }: { method: string }) =>
      method === 'status.get' ? status : { id: '1', ok: true, result: ACCESS }
    vi.stubGlobal('api', { ...window.api, runtimeEnvironments: { call } })
    await show({ repo, snap })
    expect(snap.current).toMatchObject({ access: 'legacy', error: false })
    await show()
    clearRuntimeCompatibilityCache()
    status = createCompatibleRuntimeStatusResponse('new-runtime')
    await show({ repo, snap })
    expect(snap.current?.access).toEqual(ACCESS)
  })

  it('re-reads on Refresh only while a view shows that review', () =>
    checkReads(3, async (clicks, reads) => {
      hostedReviewAccessCache.clear()
      await show({ snap })
      await show({ snap, visible: false })
      for (let i = 0; i < clicks; i += 1) {
        await refreshGitHubSidebarCaches(REPO, makePR(42))
        refreshVisibleHostedReviewAccess(REPO, MR)
      }
      expect(reads()).toBe(1)
      await show({ snap }, { review: MR })
      await act(async () => refreshGitHubSidebarCaches(REPO, makePR(42)))
      expect(reads()).toBe(3)
    }))
})
