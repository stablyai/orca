// @vitest-environment happy-dom

// #70601: a saved reviewer costs one permissions read, and no older or partial answer may hide a save.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store/index'
import type { Repo } from '#shared/repository/repo-types'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import type {
  HostedReviewPropertiesResult,
  HostedReviewReviewer
} from '#shared/rpc-contract/source-control/hosted-review-params'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { wrapIo } from '#shared/testing/operation-count.test-support'
import {
  checkReads,
  makeDetails,
  makePR,
  PR_REPO,
  REPO
} from '../pull-request-sidebar-details.test-harness'
import { OverviewPane } from '../presentation/overview-pane'
import { hostedReviewAccessCache } from './hosted-review-access-cache'
import { labelRules } from './pull-request-label-edits'
import { reviewerRules } from './pull-request-reviewer-edits'
import { useHostedReviewAccess } from './use-hosted-review-access'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const person = (login: string, id: number): Extract<HostedReviewReviewer, { kind: 'user' }> => ({
  kind: 'user',
  login,
  avatarUrl: 'data:,',
  id,
  requested: true,
  state: null
})
const ACCESS: HostedReviewPropertiesResult = {
  reviewers: [person('ann', 1)],
  labels: [],
  author: 'morgan',
  canClose: true,
  canReopen: true,
  canChangeDraft: true,
  canEditLabels: true,
  canRequestReviewers: true,
  allowsMultipleReviewers: true
}
const PR: HostedReviewInfo = {
  ...makePR(42),
  provider: 'github',
  status: 'success',
  updatedAt: '2026-12-16T10:00:00Z',
  githubRepository: PR_REPO
}
const MR: HostedReviewInfo = {
  ...PR,
  provider: 'gitlab',
  url: 'https://gitlab.com/acme/app/-/merge_requests/42',
  githubRepository: undefined,
  gitlabProject: { host: 'gitlab.com', path: 'acme/app' }
}

type Details = Parameters<typeof OverviewPane>[0]['details']
type View = {
  review: HostedReviewInfo
  repo?: Repo
  visible?: boolean
  details?: Details
  detailsReadAt?: number
}

const LOADING: Details = { description: { status: 'loading' }, reviewers: { status: 'loading' } }
const detailsSaying = (item: Partial<GitHubWorkItemDetails['item']>): Details => ({
  description: { status: 'loaded', data: { body: 'text' }, empty: false },
  reviewers: {
    status: 'loaded',
    data: {
      item: { ...makeDetails(makePR(42)).item, ...item },
      decision: null,
      rows: [],
      labels: item.labels ?? []
    },
    empty: false
  }
})
const NO_DETAILS = { item: null, decision: null, rows: [], labels: [] }
const asked = (...logins: string[]) => ({
  reviewRequests: logins.map((login) => ({ login, name: null, avatarUrl: '' })),
  latestReviews: [],
  hasTeamReviewRequests: false
})

function Page({ review, repo = REPO, visible = true, details = LOADING, detailsReadAt = 0 }: View) {
  return createElement(OverviewPane, {
    review,
    stackMap: null,
    permissions: useHostedReviewAccess(repo, review, visible),
    details,
    detailsReadAt,
    onReloadDetails: () => {},
    onSaveDescription: async () => {},
    boundary: null
  })
}

describe('saving from the Overview tab', () => {
  let root: Root
  let page: HTMLElement
  const read = vi.fn<() => Promise<HostedReviewPropertiesResult>>()
  const write = vi.fn<() => Promise<{ ok: boolean; error?: string }>>()
  const tick = () => act(async () => vi.advanceTimersByTimeAsync(10))
  const show = async (view: View) => {
    act(() => root.render(createElement(TooltipProvider, null, createElement(Page, view))))
    await tick()
  }
  const reviewers = () => [...page.querySelectorAll('[role=img]')].map((shown) => shown.textContent)
  const pickReviewer = async (login: string, id: number) => {
    const [edits] = reviewerRules.inUse.values()
    act(() => edits.toggle({ ...person(login, id), requested: false }))
    await tick()
  }
  const pickLabel = async (name: string) => {
    const [edits] = labelRules.inUse.values()
    act(() => edits.toggle({ name, color: '' }))
    await tick()
  }

  beforeEach(() => {
    vi.useFakeTimers()
    read.mockReset().mockImplementation(async () => structuredClone(ACCESS))
    write.mockReset().mockResolvedValue({ ok: true })
    const call = wrapIo('rpc', async () => ({ id: '1', ok: true, result: await read() }))
    const gh = {
      ...window.api?.gh,
      onWorkItemMutated: () => () => {},
      notifyWorkItemMutated: async () => true,
      requestPRReviewers: write,
      removePRReviewers: write,
      updateIssue: write
    }
    const gl = { ...window.api?.gl, updateMRReviewers: write }
    vi.stubGlobal('api', { ...window.api, gh, gl, runtime: { ...window.api?.runtime, call } })
    useAppStore.setState({ repos: [REPO] })
    hostedReviewAccessCache.clear()
    reviewerRules.inUse.clear()
    labelRules.inUse.clear()
    page = document.createElement('div')
    root = createRoot(page)
  })

  afterEach(() => {
    act(() => root.unmount())
    clearRuntimeCompatibilityCache()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it.each([true, false])(
    'reads permissions once after each GitHub reviewer save (landed: %s)',
    async (ok) => {
      await checkReads(11, async (size, reads) => {
        hostedReviewAccessCache.clear()
        reviewerRules.inUse.clear()
        await show({ review: PR, visible: false })
        await show({ review: PR })
        const before = reads()
        write.mockResolvedValue(ok ? { ok } : { ok, error: 'HTTP 422' })
        for (let id = 2; id < 12; id += 1) {
          await pickReviewer(`reviewer-${id}-${size}`, id)
        }
        expect(reads() - before).toBe(10)
      })
    }
  )

  it.each([PR, MR])(
    'keeps a $provider save made as the panel hides, through a failed read',
    async (review) => {
      await show({ review })
      const landed = Promise.withResolvers<{ ok: boolean }>()
      write.mockReturnValueOnce(landed.promise)
      await pickReviewer('bo', 2)
      await show({ review, visible: false })
      const before = read.mock.calls.length
      await act(async () => landed.resolve({ ok: true }))
      act(() => useAppStore.getState().refreshAllGitHub())
      await tick()
      expect(read).toHaveBeenCalledTimes(before)
      read.mockRejectedValueOnce(new Error('offline'))
      await show({ review })
      expect(reviewers()).toEqual(['ann', 'bo'])
      expect(read).toHaveBeenCalledTimes(before + 1)
      await show({ review, visible: false })
      await show({ review })
      expect(reviewers()).toEqual(['ann'])
    }
  )

  it.each([PR, MR])(
    'keeps a saved $provider reviewer when the next read has no list, until a newer one',
    async (review) => {
      const older = { details: detailsSaying(asked('ann')), detailsReadAt: Date.now() }
      await show({ review, ...older })
      const { reviewers: _, ...limited } = ACCESS
      read.mockResolvedValue(limited)
      if (review === MR) {
        // The save itself reads the whole list first.
        read.mockResolvedValueOnce(ACCESS)
      }
      await pickReviewer('bo', 2)
      expect(reviewers()).toEqual(['ann', 'bo'])
      act(() => root.render(null))
      await show({ review, ...older })
      expect(reviewers()).toEqual(['ann', 'bo'])
      // A limited read keeps the requests it had, without the word on teams.
      const kept = { ...asked('ann'), hasTeamReviewRequests: undefined }
      await show({ review, details: detailsSaying(kept), detailsReadAt: Date.now() })
      expect(reviewers()).toEqual(['ann', 'bo'])
      await show({ review, details: detailsSaying(asked('cy')), detailsReadAt: Date.now() })
      expect(reviewers()).toEqual(['cy'])
    }
  )

  it('keeps a saved label when the next read has no list, until a newer one', async () => {
    const older = { details: detailsSaying({ labels: [] }), detailsReadAt: Date.now() }
    await show({ review: PR, ...older })
    const { labels: _, ...limited } = ACCESS
    read.mockResolvedValue(limited)
    await pickLabel('bug')
    expect(page.textContent).toContain('bug')
    await show({
      review: PR,
      details: detailsSaying({ labels: ['ui'] }),
      detailsReadAt: Date.now()
    })
    expect(page.textContent).toContain('ui')
    expect(page.textContent).not.toContain('bug')
  })

  it.each([
    ['past reviews', { latestReviews: undefined }],
    ['requests', { reviewRequests: undefined }],
    ['the word on teams', { hasTeamReviewRequests: undefined }]
  ])('never says "No reviewers" when GitHub left out %s', async (_, missing) => {
    const { reviewers: _list, ...limited } = ACCESS
    read.mockResolvedValue(limited)
    const view = { review: PR, detailsReadAt: Date.now() }
    await show({ ...view, details: detailsSaying({ ...asked(), ...missing }) })
    expect(page.textContent).not.toContain('No reviewers')
    await show({ ...view, details: detailsSaying(asked()) })
    expect(page.textContent).toContain('No reviewers')
    await show({ ...view, details: detailsSaying({ ...asked(), ...missing }) })
    expect(page.textContent).not.toContain('No reviewers')
  })

  it('drops the row when a newer answer says a team was asked, even after a save', async () => {
    await show({ review: PR })
    const { reviewers: _, ...limited } = ACCESS
    read.mockResolvedValue(limited)
    await pickReviewer('bo', 2)
    expect(reviewers()).toEqual(['ann', 'bo'])
    const team = detailsSaying({ ...asked('ann'), hasTeamReviewRequests: true })
    await show({ review: PR, details: team, detailsReadAt: Date.now() })
    expect(page.querySelector('[aria-label="Reviewers"]')).toBeNull()
    expect(page.querySelector('[aria-label="Labels"]')).not.toBeNull()
  })

  it.each([
    [PR, LOADING.reviewers],
    [MR, { status: 'loaded', data: NO_DETAILS, empty: true } as const]
  ])('never says "No reviewers" on $provider once the list is missing', async (review, state) => {
    const details = { ...LOADING, reviewers: state }
    read.mockResolvedValue({ ...ACCESS, reviewers: [] })
    await show({ review, details })
    expect(page.querySelector('[aria-label="Reviewers"]')).not.toBeNull()
    const { reviewers: _, ...limited } = ACCESS
    read.mockResolvedValue(limited)
    await show({ review: { ...review, updatedAt: '2026-12-16T10:05:00Z' }, details })
    expect(page.textContent).not.toContain('No reviewers')
  })

  it('never brings removed people or labels back from details older than an empty list', async () => {
    const older = {
      details: detailsSaying({ ...asked('ann'), labels: ['bug'] }),
      detailsReadAt: Date.now()
    }
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    read.mockResolvedValue({ ...ACCESS, reviewers: [], labels: [] })
    await show({ review: PR, ...older })
    const { reviewers: _, labels: _labels, ...limited } = ACCESS
    read.mockResolvedValue(limited)
    const review = { ...PR, updatedAt: '2026-12-16T10:05:00Z' }
    for (let render = 0; render < 3; render += 1) {
      await show({ review, ...older })
      expect(reviewers()).toEqual([])
      expect(page.textContent).not.toContain('bug')
    }
    const newer = detailsSaying({ ...asked('cy'), labels: ['ui'] })
    await show({ review, details: newer, detailsReadAt: Date.now() })
    expect(reviewers()).toEqual(['cy'])
    expect(page.textContent).toContain('ui')
  })

  it('never lists the author as a reviewer on an older server', async () => {
    const older = createCompatibleRuntimeStatusResponse('old-runtime')
    older.result.capabilities = []
    vi.stubGlobal('api', { ...window.api, runtimeEnvironments: { call: async () => older } })
    const replied = ['morgan', 'ann'].map((login) => ({ login, state: 'COMMENTED', avatarUrl: '' }))
    await show({
      review: PR,
      repo: { ...REPO, executionHostId: 'runtime:paired' },
      details: detailsSaying({ ...asked(), author: 'morgan', latestReviews: replied })
    })
    expect(reviewers()).toEqual(['ann'])
  })

  it('never lets a description be typed that would be left behind once the project is known', async () => {
    const view = { details: detailsSaying({}) }
    const pencil = () => page.querySelector('[aria-label="Edit description"]')
    await show({ ...view, review: { ...MR, gitlabProject: undefined } })
    expect(pencil()).toBeNull()
    await show({ ...view, review: MR })
    expect(pencil()).not.toBeNull()
  })
})
