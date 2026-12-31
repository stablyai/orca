import { afterEach, describe, expect, it, vi } from 'vitest'
import { ensureMainBlockingCallSlot } from '../diagnostics/main-blocking-call-slot'
import { startEventLoopDelayProbe } from '../diagnostics/event-loop-delay-probe'
import { enterSyncCall, exitSyncCall } from '../diagnostics/main-sync-calls'
import { setActiveSink } from '../observability/tracer'
import SyncDatabase from '../sqlite/sync-database'
import { currentHangBlockingCall } from './hang-blocking-call'

// Later than any real start, so the age is positive without reading the clock.
const NOW = 4_000_000_000_000

describe('currentHangBlockingCall', () => {
  it('redacts a literal the slot cut short', () => {
    ensureMainBlockingCallSlot()
    const sql = `SELECT 1 WHERE name = 'private-${'a'.repeat(400)}'`
    const call = enterSyncCall('state.db', sql)
    expect(currentHangBlockingCall(NOW)?.call).toBe("state.db: SELECT 1 WHERE name = '?'")
    exitSyncCall(call, 'state.db', sql)
  })
})

describe('orcad event-loop stall probe', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    setActiveSink(null)
  })

  it('writes nothing for quiet windows and names a blocking SQLite statement without literals', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-31T00:00:00.000Z'))
    let stallOffsetMs = 0
    const fakeNow = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => fakeNow() + stallOffsetMs)
    const records: { name?: string; attributes?: Record<string, unknown> }[] = []
    setActiveSink({
      push: (record) =>
        records.push(record as { name?: string; attributes?: Record<string, unknown> }),
      flush: () => {},
      close: () => {}
    })
    const db = new SyncDatabase(':memory:')
    let stop: (() => void) | undefined
    try {
      db.exec('CREATE TABLE items (name TEXT)')
      db.prepare("INSERT INTO items (name) VALUES ('secret-value-123')").run()
      db.function('stall_clock', () => {
        stallOffsetMs += 2_500
        vi.setSystemTime(Date.now() + 2_500)
        return 1
      })
      stop = startEventLoopDelayProbe('orcad', '/unused', {})

      // Quiet minute (past the 30 s idle threshold) writes nothing.
      vi.advanceTimersByTime(65_000)
      expect(records).toEqual([])

      // Stall across the next idle tick deadline inside a real SQLite statement.
      const sql = "SELECT stall_clock() FROM items WHERE name = 'secret-value-123'"
      db.prepare(sql).get()
      vi.advanceTimersByTime(62_000)

      expect(records).toHaveLength(1)
      expect(records[0]?.name).toBe('eventLoop.stalls')
      expect(records[0]?.attributes).toMatchObject({
        'eventLoop.process': 'orcad',
        'eventLoop.maxGapMs': 2500,
        'eventLoop.longGapSyncCall': ":memory:: SELECT stall_clock() FROM items WHERE name = '?'",
        'eventLoop.longGapSyncCallMs': 2500
      })
      expect(JSON.stringify(records[0])).not.toContain('secret-value-123')
    } finally {
      stop?.()
      db.close()
    }
  })
})
