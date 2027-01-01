import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetLayoutFramePositionForTests,
  afterLayoutFrame,
  beginLayoutFramePositions,
  LOCAL_LAYOUT_STREAM,
  noteLayoutFramePosition,
  endLayoutFramePositions,
  noteLayoutFrameEpoch,
  redrawLayoutFrames,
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

  it("holds a restarted main's reply until that main's first frame is drawn", () => {
    beginLayoutFramePositions()
    noteLayoutFrameEpoch('old')
    noteLayoutFramePosition(9)
    endLayoutFramePositions()
    beginLayoutFramePositions()
    const shown = vi.fn()
    afterLayoutFrame(1, shown)
    noteLayoutFrameEpoch('new')
    expect(shown).not.toHaveBeenCalled()
    noteLayoutFramePosition(1)
    expect(shown).toHaveBeenCalledOnce()
  })

  it('redraws from what main holds, however often, and again when asked before the snapshot', async () => {
    const statuses: string[] = []
    const stream = openLayoutFrameStream(
      {
        ...LOCAL_LAYOUT_FRAMES,
        positionKey: 'env',
        subscribeParams: { environmentId: 'env' },
        onStatus: ({ state }) => statuses.push(state)
      },
      () => {},
      () => {}
    )
    const snapshotArrives = async (): Promise<void> => {
      await Promise.resolve()
      subscriptions
        .at(-1)!
        .callbacks.onEvent({ type: 'snapshot', epoch: 'e1', seq: 1, workspaces: [] })
      await Promise.resolve()
    }
    await snapshotArrives()
    for (let round = 0; round < 5; round++) {
      redrawLayoutFrames('env')
      await snapshotArrives()
    }
    expect(subscriptions).toHaveLength(6)
    redrawLayoutFrames('env')
    redrawLayoutFrames('env')
    await snapshotArrives()
    expect(subscriptions).toHaveLength(8)
    await snapshotArrives()
    expect(subscriptions).toHaveLength(8)
    expect(statuses.at(-1)).toBe('live')
    expect(statuses).not.toContain('lost')
    // A refresh would make main ask its server again.
    expect(subscriptions.map(({ params }) => params)).toEqual(
      Array.from({ length: 8 }, () => ({ environmentId: 'env' }))
    )
    stream.close()
  })

  it("settles a restarted server's reply on that server's frame, never on the old run's position", async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const oldSeq of [40, 3]) {
      _resetLayoutFramePositionForTests()
      const stream = openLayoutFrameStream(
        { ...LOCAL_LAYOUT_FRAMES, positionKey: 'env', subscribeParams: { environmentId: 'env' } },
        () => {},
        () => {}
      )
      const snapshot = async (run: string, sourceSeq: number): Promise<void> => {
        await Promise.resolve()
        const frame = { type: 'snapshot', epoch: `e-${run}`, seq: 0, workspaces: [] }
        subscriptions.at(-1)!.callbacks.onEvent({ ...frame, sourceSeq, sourceRuntimeId: run })
        await Promise.resolve()
      }
      await snapshot('old', oldSeq)
      const settled: string[] = []
      const reply = (run: string) =>
        afterLayoutFrame(6, () => settled.push(run), 'env', undefined, run)
      reply('new')
      await snapshot('old', 41)
      expect(settled).toEqual([])
      await snapshot('new', 5)
      expect(settled).toEqual([])
      await snapshot('new', 6)
      expect(settled).toEqual(['new'])

      // A run whose frames never come holds a reply for two bounds, and later replies not at all.
      reply('never-streams')
      vi.advanceTimersByTime(REMOTE_LAYOUT_FRAME_WAIT_TIMEOUT_MS)
      await snapshot('new', 7)
      expect(settled).toEqual(['new'])
      vi.advanceTimersByTime(REMOTE_LAYOUT_FRAME_WAIT_TIMEOUT_MS)
      reply('never-streams')
      reply('old')
      expect(settled).toEqual(['new', 'never-streams', 'never-streams', 'old'])
      stream.close()
    }
  })
})
