// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { retainBackgroundPreviewRefresh } from './github-background-preview-admission'

let visibility: DocumentVisibilityState = 'visible'

beforeEach(() => {
  vi.useFakeTimers()
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function preview(answer: () => Promise<string | null>) {
  const state: { snapshot: { value: string; fetchedAt: number } | null } = { snapshot: null }
  const load = vi.fn(async () => {
    const value = await answer()
    if (value) {
      state.snapshot = { value, fetchedAt: Date.now() }
    }
    return value
  })
  const refresh = {
    freshMs: 60_000,
    load,
    read: () => state.snapshot,
    settled: (value: string) => value === 'merged'
  }
  return { load, refresh, state }
}

const flush = () => vi.advanceTimersByTimeAsync(0)

it('shares one loop per key and holds a third key until a permit frees', async () => {
  const gate = Promise.withResolvers<string>()
  const a = preview(() => gate.promise)
  const b = preview(() => new Promise<string>(() => {}))
  const c = preview(async () => 'open')
  const releases = [
    retainBackgroundPreviewRefresh('a', a.refresh),
    retainBackgroundPreviewRefresh('a', a.refresh),
    retainBackgroundPreviewRefresh('b', b.refresh),
    retainBackgroundPreviewRefresh('c', c.refresh)
  ]
  try {
    await flush()
    expect([a.load, b.load, c.load].map((load) => load.mock.calls.length)).toEqual([1, 1, 0])
    gate.resolve('open')
    await flush()
    expect(c.load).toHaveBeenCalledTimes(1)
  } finally {
    releases.forEach((release) => release())
  }
})

it("keeps a failed read's backoff across visibility changes", async () => {
  const failing = preview(async () => null)
  const release = retainBackgroundPreviewRefresh('failing', failing.refresh)
  try {
    await flush()
    expect(failing.load).toHaveBeenCalledTimes(1)
    visibility = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(119_999)
    expect(failing.load).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(failing.load).toHaveBeenCalledTimes(2)
  } finally {
    release()
  }
})

it('polls from the remaining freshness and stops once the answer is settled', async () => {
  const answers = ['open', 'merged']
  const pr = preview(async () => answers.shift() ?? null)
  const release = retainBackgroundPreviewRefresh('pr', pr.refresh)
  try {
    await flush()
    expect(pr.load).toHaveBeenCalledTimes(1)
    // A hover reads it again halfway through, so the next background read moves out with it.
    await vi.advanceTimersByTimeAsync(30_000)
    pr.state.snapshot = { value: 'open', fetchedAt: Date.now() }
    await vi.advanceTimersByTimeAsync(59_999)
    expect(pr.load).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(pr.load).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(pr.load).toHaveBeenCalledTimes(2)
  } finally {
    release()
  }
})
