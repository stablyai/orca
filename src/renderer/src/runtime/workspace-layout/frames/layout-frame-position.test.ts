import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetLayoutFramePositionForTests,
  afterLayoutFrame,
  beginLayoutFramePositions,
  LOCAL_LAYOUT_STREAM,
  noteLayoutFramePosition,
  REMOTE_LAYOUT_FRAME_WAIT_TIMEOUT_MS
} from './layout-frame-position'
import { LOCAL_LAYOUT_FRAMES, openLayoutFrameStream } from './layout-frame-stream'

type SubCallbacks = {
  onEvent: (value: unknown) => void
  onError: (error: unknown) => void
  onClose: () => void
}

const subscriptions: {
  params: unknown
  callbacks: SubCallbacks
  unsubscribed: boolean
}[] = []

vi.mock('../../rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: vi.fn(
    async (_target: unknown, _method: string, params: unknown, callbacks: SubCallbacks) => {
      const record = {
        params,
        callbacks,
        unsubscribed: false
      }
      subscriptions.push(record)
      return {
        unsubscribe: () => {
          record.unsubscribed = true
        }
      }
    }
  )
}))

describe('layout-frame-position progress-based stall recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    subscriptions.length = 0
    _resetLayoutFramePositionForTests()
  })

  afterEach(() => {
    _resetLayoutFramePositionForTests()
    vi.useRealTimers()
  })

  it('resyncs a stalled live local stream on no progress and releases the waiter once resynced', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const frames: unknown[] = []
    const stream = openLayoutFrameStream(
      LOCAL_LAYOUT_FRAMES,
      (frame) => frames.push(frame),
      () => {}
    )
    try {
      await Promise.resolve()
      expect(subscriptions).toHaveLength(1)
      subscriptions[0].callbacks.onEvent({
        type: 'snapshot',
        epoch: 'e1',
        seq: 5,
        workspaces: []
      })
      await Promise.resolve()

      const settled: string[] = []
      afterLayoutFrame(6, () => settled.push('after-6'), LOCAL_LAYOUT_STREAM)

      vi.advanceTimersByTime(REMOTE_LAYOUT_FRAME_WAIT_TIMEOUT_MS - 1)
      expect(settled).toEqual([])
      expect(subscriptions).toHaveLength(1)

      // No progress within the bound: resyncs from the owner instead of hanging forever.
      vi.advanceTimersByTime(1)
      await Promise.resolve()
      expect(subscriptions[0].unsubscribed).toBe(true)
      expect(subscriptions).toHaveLength(2)
      expect(settled).toEqual([])

      // Owner answers the resync with a fresh snapshot holding seq 6 -> waiter runs with fresh state.
      subscriptions[1].callbacks.onEvent({
        type: 'snapshot',
        epoch: 'e1',
        seq: 6,
        workspaces: []
      })
      await Promise.resolve()
      expect(settled).toEqual(['after-6'])
    } finally {
      stream.close()
      warnSpy.mockRestore()
    }
  })

  it('releases the waiter if the resync itself stalls without delivering a snapshot', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stream = openLayoutFrameStream(
      LOCAL_LAYOUT_FRAMES,
      () => {},
      () => {}
    )
    try {
      await Promise.resolve()
      subscriptions[0].callbacks.onEvent({
        type: 'snapshot',
        epoch: 'e1',
        seq: 5,
        workspaces: []
      })
      await Promise.resolve()

      const settled: string[] = []
      afterLayoutFrame(6, () => settled.push('after-6'), LOCAL_LAYOUT_STREAM)

      // First bound triggers resync.
      vi.advanceTimersByTime(REMOTE_LAYOUT_FRAME_WAIT_TIMEOUT_MS)
      await Promise.resolve()
      expect(subscriptions).toHaveLength(2)

      // Resync stream never answers: second bound still releases the waiter.
      vi.advanceTimersByTime(REMOTE_LAYOUT_FRAME_WAIT_TIMEOUT_MS)
      await Promise.resolve()
      expect(settled).toEqual(['after-6'])
    } finally {
      stream.close()
      warnSpy.mockRestore()
    }
  })

  it('resets the stall bound while frames make forward progress and only recovers once progress stops', () => {
    beginLayoutFramePositions(LOCAL_LAYOUT_STREAM)
    noteLayoutFramePosition(3, LOCAL_LAYOUT_STREAM)

    const settled: string[] = []
    afterLayoutFrame(6, () => settled.push('after-6'), LOCAL_LAYOUT_STREAM)

    // Progress at 4s and 8s keeps the wait alive past a single 5s window.
    vi.advanceTimersByTime(4_000)
    noteLayoutFramePosition(4, LOCAL_LAYOUT_STREAM)
    vi.advanceTimersByTime(4_000)
    noteLayoutFramePosition(5, LOCAL_LAYOUT_STREAM)
    expect(settled).toEqual([])

    // Duplicate/non-advancing seq does not extend the stall bound.
    vi.advanceTimersByTime(4_000)
    noteLayoutFramePosition(5, LOCAL_LAYOUT_STREAM)
    expect(settled).toEqual([])
    vi.advanceTimersByTime(1_000)
    expect(settled).toEqual(['after-6'])
  })

  it('passes refresh: true when resyncing a stalled paired fanout stream so desktop main refreshes upstream', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stream = openLayoutFrameStream(
      {
        target: { kind: 'local' },
        positionKey: 'env-paired-1',
        subscribeParams: { environmentId: 'env-paired-1' },
        draws: () => () => true
      },
      () => {},
      () => {}
    )
    try {
      await Promise.resolve()
      expect(subscriptions).toHaveLength(1)
      expect(subscriptions[0].params).toEqual({ environmentId: 'env-paired-1' })

      subscriptions[0].callbacks.onEvent({
        type: 'snapshot',
        epoch: 'e-remote',
        seq: 0,
        sourceSeq: 5,
        workspaces: []
      })
      await Promise.resolve()

      const settled: string[] = []
      afterLayoutFrame(6, () => settled.push('after-6'), 'env-paired-1')

      vi.advanceTimersByTime(REMOTE_LAYOUT_FRAME_WAIT_TIMEOUT_MS)
      await Promise.resolve()
      expect(subscriptions).toHaveLength(2)
      expect(subscriptions[1].params).toEqual({ environmentId: 'env-paired-1', refresh: true })
      expect(settled).toEqual([])

      subscriptions[1].callbacks.onEvent({
        type: 'snapshot',
        epoch: 'e-remote',
        seq: 0,
        sourceSeq: 6,
        workspaces: []
      })
      await Promise.resolve()
      expect(settled).toEqual(['after-6'])
    } finally {
      stream.close()
      warnSpy.mockRestore()
    }
  })
})
