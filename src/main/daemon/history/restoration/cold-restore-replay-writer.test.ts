import { afterEach, describe, expect, it, vi } from 'vitest'
import { ColdRestoreReplayWriter } from './cold-restore-replay-writer'
import { DurableHistoryReplayEmulator } from './durable-history-replay-emulator'

describe('ColdRestoreReplayWriter slow replay report', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it.each([
    { elapsedMs: 999, reported: false },
    { elapsedMs: 1_500, reported: true }
  ])('reports a replay that took $elapsedMs ms: $reported', async ({ elapsedMs, reported }) => {
    vi.useFakeTimers({ toFake: ['performance'] })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const emulator = new DurableHistoryReplayEmulator({ cols: 80, rows: 24, scrollback: 100 })
    const replay = new ColdRestoreReplayWriter(emulator)
    try {
      await replay.write('hello\r\n')
      await replay.resize(100, 24)
      vi.advanceTimersByTime(elapsedMs)
      replay.reportIfSlow('session-1')
    } finally {
      emulator.dispose()
    }
    expect(warn.mock.calls).toEqual(
      reported
        ? [['[history] slow history replay: 1500ms, 2 ops, 1 resizes, 7 chars:', 'session-1']]
        : []
    )
  })
})
