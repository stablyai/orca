import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CHILD_TERMINAL_ROW,
  closeCodexTurn,
  codexTurn,
  NOW,
  TERMINAL_ROW,
  WINDOW_MS
} from './codex-turn-failure-stop.test-fixture'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  closeCodexTurn()
  vi.useRealTimers()
})

describe('a person stops a Codex turn that Codex then reports as failed', () => {
  it('shows no error row for the failed completion, and the turn reads stopped', () => {
    const turn = codexTurn()
    turn.stop('user-stop')
    turn.failed(NOW + 2_000)
    expect(turn.errors()).toEqual([])
    expect(turn.outcome()).toBe('cancellation')
  })

  it('shows none for its error notice and completion, on either writer', () => {
    for (const deferred of [false, true]) {
      const turn = codexTurn({ deferred })
      turn.stop('user-stop')
      turn.notice(NOW + 29_000)
      turn.failed(NOW + 29_500)
      turn.drain()
      expect(turn.errors()).toEqual([])
    }
  })

  it('shows none when the person closed the chat on it', () => {
    const turn = codexTurn()
    turn.stop('user-close')
    turn.failed(NOW + 1_000)
    expect(turn.errors()).toEqual([])
  })

  it('judges the error notice by when the handler received it, not when Orca got to it', () => {
    const turn = codexTurn()
    turn.stop('user-stop')
    turn.notice(NOW + WINDOW_MS - 1_000, NOW + WINDOW_MS + 10_000)
    expect(turn.errors()).toEqual([])
  })

  it('drops it at the Stop itself and at the window’s far edge', () => {
    for (const at of [NOW, NOW + WINDOW_MS]) {
      const turn = codexTurn()
      turn.stop('user-stop')
      turn.notice(at)
      expect(turn.errors()).toEqual([])
    }
  })

  it('shows none for a stopped command turn, on either writer', () => {
    for (const deferred of [false, true]) {
      const turn = codexTurn({ deferred, command: true })
      turn.stop('user-stop')
      turn.notice(NOW + 2_000)
      turn.failed(NOW + 2_500)
      turn.drain()
      expect(turn.errors()).toEqual([])
    }
  })

  it('shows no failure row for a stopped compaction Codex ended without a marker', () => {
    const turn = codexTurn({ command: true })
    turn.stop('user-stop')
    turn.completed(NOW + 2_000)
    expect(turn.errors()).toEqual([])
    expect(turn.outcome()).toBe('cancellation')
  })

  it('shows none when Codex repeats a stopped compaction’s failed completion, on either writer', () => {
    for (const deferred of [false, true]) {
      const turn = codexTurn({ deferred, command: true })
      turn.stop('user-stop')
      turn.failed(NOW + 1_000)
      turn.drain()
      // The repeat arrives after the first completion settled the command.
      turn.failed(NOW + 2_000)
      turn.drain()
      expect(turn.errors()).toEqual([])
      expect(turn.outcome()).toBe('cancellation')
    }
  })

  it('shows none for that repeat after eight more compactions settled inside the window', () => {
    const turn = codexTurn({ command: true })
    turn.stop('user-stop')
    turn.failed(NOW + 1_000)
    for (let n = 0; n < 8; n += 1) {
      turn.otherCompaction(`other-${n}`, NOW + 2_000 + n)
    }
    turn.failed(NOW + 3_000)
    expect(turn.errors()).toEqual([])
    expect(turn.outcome()).toBe('cancellation')
  })

  it('shows none for that repeat after a child thread’s turn under the same provider turn id', () => {
    const turn = codexTurn({ command: true })
    turn.stop('user-stop')
    turn.failed(NOW + 1_000)
    turn.childFailed(NOW + 2_000, NOW + 3_000)
    turn.failed(NOW + 4_000)
    // Only the child's own failure shows: the Stop was the compaction's, on its thread.
    expect(turn.errors().map((row) => row.itemId)).toEqual([CHILD_TERMINAL_ROW])
    expect(turn.outcome()).toBe('cancellation')
  })

  it('keeps a child thread’s same-id turn apart while the compaction still runs', () => {
    const turn = codexTurn({ command: true, transitions: true })
    turn.stop('user-stop')
    // The child's turn starts and fails under the id while the compaction is still carried.
    turn.childFailed(NOW + 1_000, NOW + 2_000)
    turn.failed(NOW + 3_000)
    // The child's failure keeps its row; the compaction ends once, by its own end, stopped.
    expect(turn.errors().map((row) => row.itemId)).toEqual([CHILD_TERMINAL_ROW])
    expect(turn.turns()).toEqual(['command-turn'])
    expect(turn.turn()?.completedAt).toBe(NOW + 3_000)
    expect(turn.outcome()).toBe('cancellation')
  })
})

describe('the links kept for settled compactions', () => {
  it('drop the oldest past their cap of 64, even inside the window', () => {
    const turn = codexTurn({ command: true })
    turn.stop('user-stop')
    turn.failed(NOW + 1_000)
    for (let n = 0; n < 64; n += 1) {
      turn.otherCompaction(`other-${n}`, NOW + 2_000 + n)
    }
    // Past the cap the stopped compaction's link is gone, so its repeat reads as Codex's own.
    turn.failed(NOW + 3_000)
    expect(turn.errors().map((row) => row.itemId)).toEqual([TERMINAL_ROW])
  })
})

describe('a repeated failed completion for a settled compaction, settled as production does', () => {
  it('writes no second turn record, and the compaction reads stopped, on either writer', () => {
    for (const deferred of [false, true]) {
      const turn = codexTurn({ deferred, command: true, transitions: true })
      turn.stop('user-stop')
      turn.failed(NOW + 1_000)
      turn.drain()
      turn.failed(NOW + 2_000)
      turn.drain()
      expect(turn.turns()).toEqual(['command-turn'])
      expect(turn.errors()).toEqual([])
      expect(turn.outcome()).toBe('cancellation')
    }
  })

  it('still writes a repeated completion of an ordinary turn only once', () => {
    const turn = codexTurn({ transitions: true })
    turn.failed(NOW + 1_000)
    turn.failed(NOW + 2_000)
    expect(turn.turns()).toEqual(['provider-turn'])
    expect(turn.turn()?.completedAt).toBe(NOW + 1_000)
    expect(turn.errors()).toHaveLength(1)
  })

  it('writes none for a real failure past the window either, which keeps its one error row', () => {
    const turn = codexTurn({ command: true, transitions: true })
    turn.stop('user-stop')
    turn.failed(NOW + 1_000)
    turn.failed(NOW + WINDOW_MS + 1_000)
    expect(turn.turns()).toEqual(['command-turn'])
    expect(turn.errors()).toHaveLength(1)
    expect(turn.outcome()).toBe('cancellation')
  })
})

describe('a real Codex failure keeps exactly one error row', () => {
  it('with no Stop, notice and completion alike, on either writer', () => {
    for (const deferred of [false, true]) {
      const turn = codexTurn({ deferred })
      turn.notice(NOW)
      turn.failed(NOW + 500)
      turn.drain()
      expect(turn.errors()).toHaveLength(1)
      expect(turn.outcome()).toBe('failure')
    }
  })

  it('one millisecond past the window', () => {
    const turn = codexTurn()
    turn.stop('user-stop')
    turn.notice(NOW + WINDOW_MS + 1)
    expect(turn.errors()).toHaveLength(1)
  })

  it('when its completion fails past the window after a notice the Stop dropped', () => {
    for (const deferred of [false, true]) {
      const turn = codexTurn({ deferred })
      turn.stop('user-stop')
      turn.notice(NOW + 29_000)
      turn.failed(NOW + 31_000)
      turn.drain()
      expect(turn.errors()).toHaveLength(1)
      expect(turn.outcome()).toBe('failure')
    }
  })

  it('when that completion names no turn and the writer resolves it after the turn ended', () => {
    const turn = codexTurn({ deferred: true })
    turn.stop('user-stop')
    turn.notice(NOW + 29_000)
    turn.failed(NOW + 31_000, {})
    turn.drain()
    // The turn's own terminal row, in the turn: what the frame named when it arrived.
    expect(turn.errors().map((row) => [row.itemId, row.turnScope?.kind])).toEqual([
      [TERMINAL_ROW, 'turn']
    ])
  })

  it('when it failed before the Stop, even though the turn then reads stopped', () => {
    // The error notice came before the Stop, so it is a real error and its row stays.
    const turn = codexTurn()
    turn.notice(NOW - 1_000)
    turn.stop('user-stop')
    turn.failed(NOW + 2_000)
    expect(turn.errors()).toHaveLength(1)
    expect(turn.outcome()).toBe('cancellation')
  })

  it('when the Stop was for another turn', () => {
    const turn = codexTurn()
    turn.stop('user-stop', 'earlier-turn')
    turn.failed(NOW + 1_000)
    expect(turn.errors()).toHaveLength(1)
  })

  it('when Orca, not a person, stopped it', () => {
    for (const reason of ['host-stop', 'evict', 'context-clear'] as const) {
      const turn = codexTurn()
      turn.stop(reason)
      turn.failed(NOW + 1_000)
      expect(turn.errors()).toHaveLength(1)
    }
  })

  it('for a stopped compaction whose error notice the Stop dropped, ended without a marker later', () => {
    for (const deferred of [false, true]) {
      const turn = codexTurn({ deferred, command: true })
      turn.stop('user-stop')
      turn.notice(NOW + 29_000)
      turn.completed(NOW + 31_000)
      turn.drain()
      expect(turn.errors()).toHaveLength(1)
      expect(turn.outcome()).toBe('failure')
    }
  })

  it('once, not twice, for a compaction whose error notice shows', () => {
    for (const deferred of [false, true]) {
      for (const stopped of [false, true]) {
        const turn = codexTurn({ deferred, command: true })
        if (stopped) {
          turn.stop('user-stop')
        }
        // Past the window, so a Stop leaves this notice's row too.
        turn.notice(NOW + 31_000)
        turn.completed(NOW + 32_000)
        turn.drain()
        expect(turn.errors()).toHaveLength(1)
      }
    }
  })

  it('once for a compaction whose error notice names no turn', () => {
    const turn = codexTurn({ command: true })
    turn.notice(NOW + 1_000, undefined, {})
    turn.completed(NOW + 2_000)
    expect(turn.errors()).toHaveLength(1)
  })

  it('for a new turn that reuses a stopped compaction’s provider turn id inside the window', () => {
    // The production settlement path: the new turn's end is written, not taken for a repeat.
    const turn = codexTurn({ command: true, transitions: true })
    turn.stop('user-stop')
    turn.failed(NOW + 1_000)
    // Codex starts an ordinary turn under the same id, and it fails for its own reason.
    turn.started(NOW + 2_000)
    turn.failed(NOW + 3_000)
    expect(turn.errors()).toHaveLength(1)
    expect(turn.outcome('provider-turn')).toBe('failure')
    expect(turn.outcome()).toBe('cancellation')
  })

  it('for a compaction Codex ended without a marker and no Stop', () => {
    const turn = codexTurn({ command: true })
    turn.completed(NOW + 2_000)
    expect(turn.errors()).toHaveLength(1)
    expect(turn.outcome()).toBe('failure')
  })
})

describe('a failed completion the writer refuses', () => {
  it('returns the refusal, so the frame is retried rather than its row lost', () => {
    const turn = codexTurn()
    turn.stop('user-stop')
    turn.notice(NOW + 29_000)
    turn.reject(true)
    const [admission] = turn.failed(NOW + 31_000)
    expect(admission).toMatchObject({ accepted: false })
    turn.reject(false)
    turn.failed(NOW + 31_000)
    expect(turn.errors()).toHaveLength(1)
  })
})
