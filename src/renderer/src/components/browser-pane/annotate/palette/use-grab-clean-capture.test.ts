// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserSetGrabModeResult } from '../../../../../../shared/browser/element-grab/browser-grab-types'

const sentDisables = vi.hoisted((): (string | undefined)[] => [])
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (_target: unknown, method: string, params: Record<string, unknown>) => {
    if (method === 'browser.grab.setMode' && params.enabled === false) {
      sentDisables.push(typeof params.requestId === 'string' ? params.requestId : undefined)
      return Promise.resolve({ ok: true, clean: true, cleanFrameMark: 9 })
    }
    return Promise.resolve(method === 'browser.grab.cancel' ? { cancelled: false } : null)
  }
}))

import { RemoteBrowserInputQueue } from '../../stream-remote/remote-browser-input-queue'
import { createRemoteBrowserGuestToolsTransport } from '../../stream-remote/remote-browser-guest-tools-transport'
import {
  REMOTE_CLEAN_FRAME_DEADLINE_MS,
  REMOTE_UNMARKED_FRAME_GRACE_MS,
  useRemoteStreamedDrawCapture
} from './use-grab-clean-capture'

type Frame = { url: string | null; cleanMark: number | undefined }

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function renderDrawCapture(teardown: () => Promise<BrowserSetGrabModeResult>, grabActive = true) {
  let teardowns = 0
  const transport = {
    setGrabMode: () => {
      teardowns += 1
      return teardown()
    },
    cancelGrab: async () => true
  }
  const grabActiveRef = { current: grabActive }
  const initialFrame: Frame = { url: 'blob:picker', cleanMark: undefined }
  const hook = renderHook(
    (frame: Frame) => useRemoteStreamedDrawCapture(transport, grabActiveRef, frame, 'document'),
    { initialProps: initialFrame }
  )
  const waitForCleanPage = (): { settled: () => boolean | 'pending' } => {
    let outcome: boolean | 'pending' = 'pending'
    void hook.result.current.waitForCleanPage('page').then((clean) => {
      outcome = clean
    })
    return { settled: () => outcome }
  }
  const showFrame = (frame: Frame) => act(async () => hook.rerender(frame))
  return { waitForCleanPage, showFrame, grabActiveRef, teardowns: () => teardowns }
}

it('waits for the frame carrying the teardown mark and fails at the deadline without it', async () => {
  let mark = 3
  const { waitForCleanPage, showFrame } = renderDrawCapture(async () => ({
    ok: true,
    clean: true,
    cleanFrameMark: ++mark
  }))

  const draw = waitForCleanPage()
  // In flight when the picker came down: newer, but captured before the teardown.
  await showFrame({ url: 'blob:in-flight', cleanMark: 3 })
  expect(draw.settled()).toBe('pending')
  await showFrame({ url: 'blob:clean', cleanMark: 4 })
  expect(draw.settled()).toBe(true)

  const stalled = waitForCleanPage()
  await showFrame({ url: 'blob:still-in-flight', cleanMark: 4 })
  await act(() => vi.advanceTimersByTimeAsync(REMOTE_CLEAN_FRAME_DEADLINE_MS))
  expect(stalled.settled()).toBe(false)
})

it('still opens Draw on a host that sends no mark, on its next frame or on a page that stays still', async () => {
  const { waitForCleanPage, showFrame } = renderDrawCapture(async () => ({ ok: true, clean: true }))

  const repainted = waitForCleanPage()
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(repainted.settled()).toBe('pending')
  await showFrame({ url: 'blob:repaint', cleanMark: undefined })
  expect(repainted.settled()).toBe(true)

  const still = waitForCleanPage()
  await act(() => vi.advanceTimersByTimeAsync(REMOTE_UNMARKED_FRAME_GRACE_MS - 1))
  expect(still.settled()).toBe('pending')
  await act(() => vi.advanceTimersByTimeAsync(1))
  expect(still.settled()).toBe(true)
})

it('tears down again after an unconfirmed teardown even though the picker reads idle', async () => {
  let result: BrowserSetGrabModeResult | Error = { ok: true, clean: false }
  const { waitForCleanPage, grabActiveRef, teardowns } = renderDrawCapture(async () => {
    if (result instanceof Error) {
      throw result
    }
    return result
  })

  const unclean = waitForCleanPage()
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(unclean.settled()).toBe(false)

  // The failed switch resets the picker's state to idle; the host's picker may still be up.
  grabActiveRef.current = false
  result = new Error('rpc failed')
  const failed = waitForCleanPage()
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(failed.settled()).toBe(false)

  result = { ok: true, clean: true }
  const confirmed = waitForCleanPage()
  await act(() => vi.advanceTimersByTimeAsync(REMOTE_UNMARKED_FRAME_GRACE_MS))
  expect(confirmed.settled()).toBe(true)
  expect(teardowns()).toBe(3)

  const idle = waitForCleanPage()
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(idle.settled()).toBe(true)
  expect(teardowns()).toBe(3)
})

it('retires a queued Draw teardown before it leaves the input queue on expiry and lets a retry proceed', async () => {
  sentDisables.length = 0
  const inputQueue = new RemoteBrowserInputQueue()
  let releaseEarlierInput!: () => void
  void inputQueue.enqueue(
    () =>
      new Promise<void>((resolve) => {
        releaseEarlierInput = resolve
      })
  )
  const transport = createRemoteBrowserGuestToolsTransport({
    target: () => ({ kind: 'environment', environmentId: 'env-1' }),
    worktree: 'wt',
    remotePage: () => 'page',
    inputQueue
  })
  const grabActiveRef = { current: true }
  const initialFrame: Frame = { url: 'blob:picker', cleanMark: undefined }
  const hook = renderHook(
    (frame: Frame) => useRemoteStreamedDrawCapture(transport, grabActiveRef, frame, 'document'),
    { initialProps: initialFrame }
  )

  let firstOutcome: boolean | 'pending' = 'pending'
  void hook.result.current.waitForCleanPage('page').then((clean) => {
    firstOutcome = clean
  })
  await act(() => vi.advanceTimersByTimeAsync(REMOTE_CLEAN_FRAME_DEADLINE_MS - 1))
  expect(firstOutcome).toBe('pending')

  await act(() => vi.advanceTimersByTimeAsync(1))
  expect(firstOutcome).toBe(false)

  // Releasing the earlier input must not send the expired disable to the host.
  releaseEarlierInput()
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(sentDisables).toEqual([])

  // A fresh Draw retry takes its normal turn, sends a single disable, and confirms on the marked frame.
  let retryOutcome: boolean | 'pending' = 'pending'
  void hook.result.current.waitForCleanPage('page').then((clean) => {
    retryOutcome = clean
  })
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(sentDisables).toHaveLength(1)
  expect(sentDisables[0]).toMatch(/^draw-clean-/)
  await act(async () => hook.rerender({ url: 'blob:clean', cleanMark: 9 }))
  expect(retryOutcome).toBe(true)
})
