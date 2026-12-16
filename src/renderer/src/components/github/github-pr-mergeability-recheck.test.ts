import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  GitHubPRMergeabilityRecheck,
  type GitHubPRMergeabilityFields
} from './github-pr-mergeability-recheck'

const KEY = 'https://github.com/o/r/pull/7'

function surface(visible: boolean, answers: (GitHubPRMergeabilityFields | null)[] = []) {
  return {
    read: vi.fn(async () => answers.shift() ?? { mergeable: 'UNKNOWN' as const }),
    isVisible: () => visible,
    onResolved: vi.fn()
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

it('gives N visible surfaces of one PR a single shared re-read, and hidden surfaces none', async () => {
  const recheck = new GitHubPRMergeabilityRecheck()
  const visible = [1, 2, 3].map(() => surface(true, [{ mergeable: 'CONFLICTING' }]))
  for (const s of visible) {
    recheck.subscribe(KEY, s)
  }
  const hidden = surface(false)
  recheck.subscribe('https://github.com/o/r/pull/8', hidden)

  await vi.advanceTimersByTimeAsync(2_499)
  expect(visible.reduce((n, s) => n + s.read.mock.calls.length, 0)).toBe(0)
  await vi.advanceTimersByTimeAsync(1)
  await vi.runAllTimersAsync()

  expect(visible.reduce((n, s) => n + s.read.mock.calls.length, 0)).toBe(1)
  expect(recheck.resolved(KEY)).toEqual({ mergeable: 'CONFLICTING' })
  for (const s of visible) {
    expect(s.onResolved).toHaveBeenCalledTimes(1)
  }
  expect(hidden.read).not.toHaveBeenCalled()
})

it('backs off while GitHub is still computing and stops at the attempt cap', async () => {
  const recheck = new GitHubPRMergeabilityRecheck()
  const s = surface(true)
  const unsubscribe = recheck.subscribe(KEY, s)
  await vi.advanceTimersByTimeAsync(2_500)
  expect(s.read).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(4_999)
  expect(s.read).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(s.read).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(s.read).toHaveBeenCalledTimes(3)
  // A second surface joining the exhausted entry starts no new reads.
  recheck.subscribe(KEY, surface(true))
  recheck.resume()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(s.read).toHaveBeenCalledTimes(3)
  expect(recheck.resolved(KEY)).toBeNull()
  unsubscribe()
})
