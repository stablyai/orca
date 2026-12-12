// Guards PR #62474: a run of logged resizes, each reflowing full scrollback, held orcad's event loop for seconds.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ColdRestoreReplayWriter } from './cold-restore-replay-writer'
import { DurableHistoryReplayEmulator } from './durable-history-replay-emulator'

const REFLOW_MS = 5

describe('history replay event-loop turns', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('replays at most four 5 ms reflows per event-loop turn', async () => {
    vi.useFakeTimers({ toFake: ['performance'] })
    const emulator = new DurableHistoryReplayEmulator({ cols: 80, rows: 24, scrollback: 100 })
    const resize = emulator.resize.bind(emulator)
    let resizesThisTurn = 0
    let mostResizesInOneTurn = 0
    vi.spyOn(emulator, 'resize').mockImplementation((cols, rows) => {
      resize(cols, rows)
      vi.advanceTimersByTime(REFLOW_MS)
      resizesThisTurn += 1
      mostResizesInOneTurn = Math.max(mostResizesInOneTurn, resizesThisTurn)
    })
    let replaying = true
    const nextTurn = (): void => {
      resizesThisTurn = 0
      if (replaying) {
        setImmediate(nextTurn)
      }
    }
    setImmediate(nextTurn)
    const replay = new ColdRestoreReplayWriter(emulator)
    try {
      for (let index = 0; index < 200; index += 1) {
        await replay.resize(index % 2 === 0 ? 120 : 80, 24)
      }
    } finally {
      replaying = false
      emulator.dispose()
    }
    expect(mostResizesInOneTurn).toBe(4)
  })
})
