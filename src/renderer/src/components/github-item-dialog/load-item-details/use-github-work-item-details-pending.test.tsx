// @vitest-environment happy-dom

import { act, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '../../../../../shared/github/work-items/work-item-types'
import { setRendererUiLanguage, translate } from '@/i18n/i18n'
import { touchWorkItemDetailsCache, workItemDetailsCache } from './work-item-details-cache'
import { useGitHubWorkItemDetails } from './use-github-work-item-details'
import { armGitHubItemOpenWake } from '@/lib/work-items/github/github-item-open-wake'
import {
  resolveWorkItemDetailsError,
  settleWorkItemDetailsFetch
} from './work-item-details-fetch-settle'
import type * as FetchSettle from './work-item-details-fetch-settle'

const loadDetails = vi.hoisted(() =>
  vi.fn<(args: { wakeWslDistro?: boolean }) => Promise<GitHubWorkItemDetails | null>>()
)

vi.mock('./work-item-details-fetch-settle', async (importOriginal) => ({
  ...(await importOriginal<typeof FetchSettle>()),
  loadOrdinaryWorkItemDetails: loadDetails
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// Why: side reads go through window.api; they stay pending and on* subscriptions return an unsubscribe.
function pendingBridge(): unknown {
  return new Proxy(() => {}, {
    get: (_target, key) =>
      typeof key === 'string' && /^on[A-Z]/.test(key) ? () => () => {} : pendingBridge(),
    apply: () => new Promise<never>(() => {})
  })
}

// Synthetic data only.
const item: GitHubWorkItem = {
  id: 'fixture-pr-12',
  type: 'pr',
  number: 12,
  title: 'Sample change',
  state: 'open',
  url: 'https://github.com/sample-org/sample-repo/pull/12',
  labels: [],
  updatedAt: '2026-01-05T09:00:00Z',
  author: 'sample-author',
  repoId: 'fixture-repo'
}

function details(body: string): GitHubWorkItemDetails {
  const { repoId: _repoId, ...rest } = item
  return { item: rest, body, comments: [] }
}

type Commit = {
  detailsPending: boolean
  detailsLoaded: boolean
  error: string | null
  body: string | undefined
  detailsCacheKey: string | null
}

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
let commits: Commit[]
let rereads: { retryStartingWsl: () => void; invalidate: () => void }

function Harness({ wakeOnOpen = false }: { wakeOnOpen?: boolean }): null {
  const state = useGitHubWorkItemDetails({
    workItem: item,
    repoPath: '/fixture/sample-repo',
    effectiveRepoId: 'fixture-repo',
    sourceContext: null,
    wakeOnOpen
  })
  rereads = {
    retryStartingWsl: state.retryStartingWsl,
    invalidate: state.invalidateCurrentDetailsCache
  }
  // Why: layout effects run on every commit before paint and before the passive effect that starts the read.
  useLayoutEffect(() => {
    commits.push({
      detailsPending: state.detailsPending,
      detailsLoaded: state.detailsLoaded,
      error: state.error,
      body: state.details?.body,
      detailsCacheKey: state.detailsCacheKey
    })
  })
  return null
}

async function mount(wakeOnOpen = false): Promise<void> {
  await act(async () => root.render(<Harness wakeOnOpen={wakeOnOpen} />))
}

const wakes = () => loadDetails.mock.calls.map(([args]) => args.wakeWslDistro)

beforeEach(() => {
  commits = []
  workItemDetailsCache.clear()
  loadDetails.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  vi.stubGlobal('api', pendingBridge())
})

afterEach(async () => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  await setRendererUiLanguage('en')
})

describe('useGitHubWorkItemDetails detailsPending', () => {
  it('is pending from the first commit of an uncached item while the read is held', async () => {
    loadDetails.mockReturnValue(new Promise(() => {}))
    await mount()
    expect(commits[0]).toMatchObject({ detailsPending: true, detailsLoaded: false })
    expect(commits.every((commit) => commit.detailsPending && !commit.detailsLoaded)).toBe(true)
    expect(loadDetails).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['empty', ''],
    ['nonempty', 'Sample description']
  ])('settles to loaded on a confirmed %s read', async (_label, body) => {
    let resolve: (value: GitHubWorkItemDetails) => void = () => {}
    loadDetails.mockReturnValue(new Promise((r) => (resolve = r)))
    await mount()
    expect(commits[0]).toMatchObject({ detailsPending: true, detailsLoaded: false })
    await act(async () => resolve(details(body)))
    expect(commits.at(-1)).toMatchObject({ detailsPending: false, detailsLoaded: true, body })
  })

  it('is not pending when cached details refresh in the background', async () => {
    loadDetails.mockReturnValue(new Promise(() => {}))
    await mount()
    const key = commits[0]?.detailsCacheKey
    expect(key).toBeTruthy()
    act(() => root.unmount())
    root = createRoot(container)
    commits = []
    touchWorkItemDetailsCache(key!, {
      details: details('Cached description'),
      fetchedAt: 0,
      pending: undefined,
      rereadOwed: true
    })
    await mount()
    expect(commits[0]).toMatchObject({ detailsPending: false, detailsLoaded: true })
    expect(commits.every((commit) => !commit.detailsPending)).toBe(true)
  })

  it('stops being pending when a cold read fails', async () => {
    let reject: (error: Error) => void = () => {}
    loadDetails.mockReturnValue(new Promise((_resolve, r) => (reject = r)))
    await mount()
    expect(commits[0]?.detailsPending).toBe(true)
    await act(async () => reject(new Error('Sample failure')))
    expect(commits.at(-1)).toMatchObject({
      detailsPending: false,
      detailsLoaded: false,
      error: 'Sample failure'
    })
  })

  it('localizes unavailable and unidentifiable errors in the active UI language', async () => {
    const inflight = Promise.resolve(null)
    touchWorkItemDetailsCache('cold-key', { details: null, fetchedAt: 0, pending: inflight })
    await settleWorkItemDetailsFetch({ detailsCacheKey: 'cold-key', inflight })
    const entry = workItemDetailsCache.get('cold-key')

    expect(resolveWorkItemDetailsError(false, null, null, entry, translate)).toBe(
      'Unable to load details for this GitHub item.'
    )

    await setRendererUiLanguage('zh-Hant')
    expect(resolveWorkItemDetailsError(false, null, null, entry, translate)).toBe(
      '無法載入此 GitHub 項目的詳細資訊。'
    )
    expect(resolveWorkItemDetailsError(true, null, null, undefined, translate)).toBe(
      '無法識別此 GitHub 項目。請從「任務」重新開啟。'
    )
  })
})

describe('useGitHubWorkItemDetails WSL wake (E9)', () => {
  it('reads a restored page passively and wakes only on Retry', async () => {
    loadDetails.mockRejectedValue(new Error("WSL distro 'Ubuntu' is not running."))
    await mount()
    await act(async () => rereads.retryStartingWsl())
    await act(async () => rereads.invalidate())
    expect(wakes()).toEqual([false, true, false])
  })

  it("wakes an opened item's first read only", async () => {
    loadDetails.mockResolvedValue(details('Sample description'))
    armGitHubItemOpenWake(item)
    await mount(true)
    await act(async () => rereads.invalidate())
    expect(wakes()).toEqual([true, false])
  })

  it('keeps the PR page passive even after an open act', async () => {
    loadDetails.mockResolvedValue(details('Sample description'))
    armGitHubItemOpenWake(item)
    await mount(false)
    expect(wakes()).toEqual([false])
  })

  it('reads passively when a remount finds its open token already taken', async () => {
    loadDetails.mockResolvedValue(details('Sample description'))
    armGitHubItemOpenWake(item)
    await mount(true)
    act(() => root.unmount())
    workItemDetailsCache.clear()
    root = createRoot(container)
    await mount(true)
    expect(wakes()).toEqual([true, false])
  })

  it('ends a warm open with its first pass, so a later mutation re-read does not wake', async () => {
    loadDetails.mockReturnValue(new Promise(() => {}))
    await mount()
    const key = commits[0]!.detailsCacheKey!
    act(() => root.unmount())
    root = createRoot(container)
    loadDetails.mockClear()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
    touchWorkItemDetailsCache(key, {
      details: details('Fresh description'),
      fetchedAt: 1_000_000,
      pending: undefined
    })
    armGitHubItemOpenWake(item)
    await mount(true)
    expect(loadDetails).not.toHaveBeenCalled()
    await act(async () => rereads.invalidate())
    vi.useRealTimers()
    expect(wakes()).toEqual([false])
  })
})
