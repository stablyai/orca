// @vitest-environment happy-dom

// #70601: a saved reviewer costs one permissions read, and no row may show an answer older than the last.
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
const NO_DETAILS: Details['reviewers'] = {
  status: 'loaded',
  data: { item: null, decision: null, rows: [], labels: [] },
  empty: true
}
const asked = (...logins: string[]) => ({
  reviewRequests: logins.map((login) => ({ login, name: null, avatarUrl: '' })),
  latestReviews: [],
  hasTeamReviewRequests: false
})

function Page({ review, repo = REPO, visible = true, details = LOADING }: View) {
  return createElement(OverviewPane, {
    review,
    stackMap: null,
    permissions: useHostedReviewAccess(repo, review, visible),
    details,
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
  const row = (label: string) => page.querySelector(`[aria-label="${label}"]`)
  const onOlderServer = (): Repo => {
    const older = createCompatibleRuntimeStatusResponse('old-runtime')
    older.result.capabilities = []
    vi.stubGlobal('api', { ...window.api, runtimeEnvironments: { call: async () => older } })
    return { ...REPO, executionHostId: 'runtime:paired' }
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
    const gl = { ...window.api?.gl, updateMRReviewers: write, updateMR: write }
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

  const OLD = detailsSaying({ ...asked('ann'), labels: ['bug'] })
  it.each([
    { case: 'GitHub, had people', review: PR },
    { case: 'GitHub, had nobody', review: PR, first: { reviewers: [], labels: [] } },
    { case: 'GitHub, first visit', review: PR, first: { reviewers: undefined, labels: undefined } },
    { case: 'GitHub, after a save', review: PR, save: true },
    { case: 'GitLab, had people', review: MR },
    { case: 'GitLab, had nobody', review: MR, first: { reviewers: [], labels: [] } },
    { case: 'GitLab, after a save', review: MR, save: true }
  ])(
    'leaves the rows out while the newest permissions have no list ($case)',
    async ({ review, first, save }) => {
      const details = review === PR ? OLD : { ...LOADING, reviewers: NO_DETAILS }
      const limited = { ...ACCESS, reviewers: undefined, labels: undefined }
      read.mockResolvedValue({ ...ACCESS, ...first })
      await show({ review, details })
      if (review === MR && save) {
        // The save itself reads the whole list first.
        read.mockResolvedValueOnce(ACCESS)
      }
      read.mockResolvedValue(limited)
      if (save) {
        await pickReviewer('bo', 2)
      }
      const moved = { ...review, updatedAt: '2026-12-16T10:05:00Z' }
      for (let render = 0; render < 2; render += 1) {
        await show({ review: moved, details })
        expect([row('Reviewers'), row('Labels')]).toEqual([null, null])
      }
      read.mockResolvedValue({ ...ACCESS, reviewers: [person('cy', 3)] })
      await show({ review: { ...moved, updatedAt: '2026-12-16T10:09:00Z' }, details })
      expect(reviewers()).toEqual(['cy'])
      expect(row('Labels')).not.toBeNull()
    }
  )

  it('reads again after a GitLab label save lands on an answer newer than its list', async () => {
    await show({ review: MR })
    const landed = Promise.withResolvers<{ ok: boolean }>()
    write.mockReturnValueOnce(landed.promise)
    const [edits] = labelRules.inUse.values()
    act(() => edits.toggle({ name: 'bug', color: '' }))
    read.mockResolvedValue({ ...ACCESS, labels: undefined })
    await show({ review: { ...MR, updatedAt: '2026-12-16T10:05:00Z' } })
    expect(row('Labels')).toBeNull()
    const before = read.mock.calls.length
    await act(async () => landed.resolve({ ok: true }))
    await tick()
    expect(read).toHaveBeenCalledTimes(before + 1)
    expect(row('Labels')).toBeNull()
  })

  it.each([
    ['a team was asked', { hasTeamReviewRequests: true }],
    ['past reviews are missing', { latestReviews: undefined }],
    ['requests are missing', { reviewRequests: undefined }],
    ['the word on teams is missing', { hasTeamReviewRequests: undefined }]
  ])('shows only what the details name in full on an older server (%s)', async (_, missing) => {
    const repo = onOlderServer()
    await show({ review: PR, repo, details: detailsSaying(asked('ann')) })
    expect(reviewers()).toEqual(['ann'])
    await show({ review: PR, repo, details: detailsSaying({ ...asked(), ...missing }) })
    expect([row('Reviewers'), row('Labels')]).toEqual([null, expect.anything()])
    await show({ review: PR, repo, details: detailsSaying(asked()) })
    expect(page.textContent).toContain('No reviewers')
  })

  it('never lists the author as a reviewer on an older server', async () => {
    const replied = ['morgan', 'ann'].map((login) => ({ login, state: 'COMMENTED', avatarUrl: '' }))
    await show({
      review: PR,
      repo: onOlderServer(),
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
