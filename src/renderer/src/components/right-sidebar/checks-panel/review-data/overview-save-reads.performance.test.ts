// @vitest-environment happy-dom

// #70601: one saved reviewer or label must cost one permissions read, and must never vanish on return.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import type {
  HostedReviewPropertiesResult,
  HostedReviewReviewer
} from '#shared/rpc-contract/source-control/hosted-review-params'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { wrapIo } from '#shared/testing/operation-count.test-support'
import { checkReads, makePR, PR_REPO, REPO } from '../pull-request-sidebar-details.test-harness'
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

function Page({ review, visible }: { review: HostedReviewInfo; visible: boolean }) {
  return createElement(OverviewPane, {
    review,
    stackMap: null,
    permissions: useHostedReviewAccess(REPO, review, visible),
    details: { description: { status: 'loading' }, reviewers: { status: 'loading' } },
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
  const show = async (review: HostedReviewInfo, visible = true) => {
    act(() =>
      root.render(createElement(TooltipProvider, null, createElement(Page, { review, visible })))
    )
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
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  // GitLab takes only whole lists, so a reviewer save there first reads the current one.
  it.each([
    ['GitHub reviewer', PR, true, 1],
    ['refused GitHub reviewer', PR, false, 1],
    ['GitLab reviewer', MR, true, 2],
    ['refused GitLab reviewer', MR, false, 2]
  ])('reads permissions once after each saved %s', async (_, review, ok, perSave) => {
    await checkReads(1 + perSave * 10, async (size, reads) => {
      hostedReviewAccessCache.clear()
      reviewerRules.inUse.clear()
      await show(review, false)
      await show(review)
      const before = reads()
      write.mockResolvedValue(ok ? { ok } : { ok, error: 'HTTP 422' })
      for (let id = 2; id < 12; id += 1) {
        await pickReviewer(`reviewer-${id}-${size}`, id)
      }
      expect(reads() - before).toBe(perSave * 10)
    })
  })

  it.each([true, false])('reads once after a label save (landed: %s)', async (ok) => {
    await show(PR)
    write.mockResolvedValue(ok ? { ok } : { ok, error: 'HTTP 422' })
    await pickLabel('bug')
    expect(read).toHaveBeenCalledTimes(2)
  })

  it.each([PR, MR])(
    'keeps a $provider save made as the panel hides, through a failed read',
    async (review) => {
      await show(review)
      const landed = Promise.withResolvers<{ ok: boolean }>()
      write.mockReturnValueOnce(landed.promise)
      await pickReviewer('bo', 2)
      await show(review, false)
      const before = read.mock.calls.length
      await act(async () => landed.resolve({ ok: true }))
      act(() => useAppStore.getState().refreshAllGitHub())
      await tick()
      expect(read).toHaveBeenCalledTimes(before)
      read.mockRejectedValueOnce(new Error('offline'))
      await show(review)
      expect(reviewers()).toEqual(['ann', 'bo'])
      expect(read).toHaveBeenCalledTimes(before + 1)
      await show(review, false)
      await show(review)
      expect(reviewers()).toEqual(['ann'])
    }
  )
})
