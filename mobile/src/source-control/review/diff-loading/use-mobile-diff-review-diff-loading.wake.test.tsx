// Picking a file in Review, or Retry, may start the host's stopped WSL distro. Reading ahead to its
// neighbours, a reload that replaces the open file, and a reconnect must not (E9).
import * as z from 'zod'
import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { noteUserOpen } from '../../../query/user-open-intent'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import {
  buildMobileDiffReviewQueue,
  filterMobileDiffReviewQueue
} from '../diff-state/mobile-diff-review-queue'
import type {
  ReviewDiffState,
  ReviewScreenState
} from '../diff-state/mobile-diff-review-screen-model'
import { useMobileDiffReviewSelection } from '../diff-state/use-mobile-diff-review-selection'
import { refetchFailedReviewDiffs } from './mobile-diff-review-failed-diff-refetch'
import { reviewDiffOpenKey } from './mobile-diff-review-open-intent'
import { useMobileDiffReviewDiffLoading } from './use-mobile-diff-review-diff-loading'

vi.mock('../../settings/mobile-source-control-settings', () => ({
  useMobileSourceControlSettings: () => ({ settings: { diffShowWhitespace: true } })
}))

const worktreeId = 'repo-1::/src/app'
const target = { exec: 'local', worktree: worktreeId } as const
const diffParams = z.object({ filePath: z.string(), wakeWslDistro: z.boolean().optional() })
const PATHS = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts']
let renderer: ReactTestRenderer | null = null

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  if (renderer) {
    act(() => renderer!.unmount())
    renderer = null
  }
  vi.useRealTimers()
})

// TanStack hands answers to observers on a timer, so every step runs the ones due.
const step = async (action: () => void, ms = 5) => {
  await act(async () => action())
  await act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
}

function reviewHarness() {
  const host = { running: true, holdPassive: false }
  const reads: string[] = []
  const held: (() => void)[] = []
  const client = {
    ...createFakeRpcClient(),
    sendRequest: async (_method: string, params?: unknown): Promise<RpcResponse> => {
      const { filePath, wakeWslDistro } = diffParams.parse(params)
      reads.push(wakeWslDistro ? `${filePath} wake` : filePath)
      if (wakeWslDistro) {
        host.running = true
      }
      const refused = !host.running
      if (host.holdPassive && !wakeWslDistro) {
        await new Promise<void>((release) => held.push(release))
      }
      return refused
        ? {
            id: '1',
            ok: false,
            error: { code: 'runtime_error', message: 'distro is not running' },
            _meta: { runtimeId: 'r' }
          }
        : {
            id: '1',
            ok: true,
            result: { kind: 'text', originalContent: 'old', modifiedContent: filePath },
            _meta: { runtimeId: 'r' }
          }
    }
  }
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const shown: { diff: ReviewDiffState; pick: (path: string) => void } = {
    diff: { kind: 'idle' },
    pick: () => {}
  }
  function Review({ connected, paths }: { connected: boolean; paths: readonly string[] }) {
    const entries = paths.map((path) => ({ path, status: 'modified' as const }))
    const queue = filterMobileDiffReviewQueue(
      buildMobileDiffReviewQueue({
        worktreeId,
        statusEntries: [],
        branchEntries: [],
        commitEntries: entries,
        comments: [],
        reviewState: { version: 1, files: {} }
      }),
      'commit'
    )
    const selection = useMobileDiffReviewSelection(queue, null, () =>
      noteUserOpen(reviewDiffOpenKey(worktreeId))
    )
    const screenState: ReviewScreenState = {
      kind: 'ready',
      status: { entries: [], conflictOperation: 'unknown' },
      branchCompare: null,
      commit: { commitOid: 'b'.repeat(40), parentOid: 'a'.repeat(40), entries },
      comments: [],
      reviewState: { version: 1, files: {} }
    }
    shown.diff = useMobileDiffReviewDiffLoading({
      hostId: 'host-1',
      client,
      connState: connected ? 'connected' : 'disconnected',
      target,
      currentItem: selection.currentItem,
      filteredQueue: queue,
      currentIndex: selection.currentIndex,
      screenState,
      statusRevision: 0
    })
    shown.pick = (path) => selection.selectIndex(queue.findIndex((item) => item.filePath === path))
    return null
  }
  const show = (connected = true, paths = PATHS) =>
    step(() => {
      const element = createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(Review, { connected, paths })
      )
      if (renderer) {
        renderer.update(element)
      } else {
        renderer = create(element)
      }
    })
  return {
    host,
    show,
    diff: () => shown.diff.kind,
    pick: (path: string) => step(() => shown.pick(path)),
    retry: () => step(() => refetchFailedReviewDiffs(queryClient, 'host-1', target)),
    release: () => step(() => held.splice(0).forEach((release) => release())),
    settlePrefetch: () => step(() => {}, 2_000),
    startPrefetch: () => step(() => {}, 360),
    takeReads: () => reads.splice(0)
  }
}

it('wakes for the picked file but not for the neighbours read ahead of it', async () => {
  const review = reviewHarness()
  await review.show()
  await review.settlePrefetch()
  expect(review.takeReads()).toEqual(['a.ts', 'b.ts', 'e.ts'])

  review.host.running = false
  await review.pick('c.ts')
  expect(review.diff()).toBe('ready')
  review.host.running = false
  await review.settlePrefetch()

  expect(review.takeReads()).toEqual(['c.ts wake', 'd.ts'])
})

it('reads again as the pick when it joined a neighbour read the host refused', async () => {
  const review = reviewHarness()
  await review.show()
  review.host.running = false
  review.host.holdPassive = true
  await review.startPrefetch()
  await review.pick('b.ts')
  expect(review.diff()).toBe('loading')
  await review.release()

  expect(review.takeReads()).toEqual(['a.ts', 'b.ts', 'b.ts wake'])
  expect(review.diff()).toBe('ready')
})

it('stays passive when a reload replaces the open file, and wakes for Retry', async () => {
  const review = reviewHarness()
  await review.show()
  // A pick answered from cache ends there, so the replacement below cannot spend it.
  await review.settlePrefetch()
  await review.pick('b.ts')
  review.takeReads()
  review.host.running = false
  await review.show(true, ['a.ts', 'c.ts', 'd.ts', 'e.ts'])
  expect(review.takeReads()).toEqual(['c.ts'])
  expect(review.diff()).toBe('error')
  await review.show(false, ['a.ts', 'c.ts', 'd.ts', 'e.ts'])
  await review.show(true, ['a.ts', 'c.ts', 'd.ts', 'e.ts'])
  expect(review.takeReads()).toEqual(['c.ts'])

  await review.retry()

  expect(review.takeReads()).toEqual(['c.ts wake'])
  expect(review.diff()).toBe('ready')
})
