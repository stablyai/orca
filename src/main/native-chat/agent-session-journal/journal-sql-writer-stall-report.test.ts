import { expect, it, vi } from 'vitest'
import { startSpan } from '../../observability/tracer'
import {
  JournalSqlWriterStallReport,
  type JournalSqlPostedWrite
} from './journal-sql-writer-stall-report'

vi.mock('../../observability/tracer', () => ({ startSpan: vi.fn(() => ({ end: vi.fn() })) }))

it('reports a still-pending write without claiming a WAL state before the first acknowledgement', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const pending = new Map<number, JournalSqlPostedWrite>()
  const report = new JournalSqlWriterStallReport(pending)
  try {
    vi.advanceTimersByTime(1_000)
    pending.set(1, {
      postedAt: performance.now(),
      op: report.posted({ type: 'effects', effects: [] })
    })
    vi.advanceTimersByTime(12_000)

    expect(startSpan).toHaveBeenCalledExactlyOnceWith('agentSession.journal-writer-stalled', {
      attributes: {
        kind: 'agent-session',
        'journal_writer.age_ms': 5_000,
        'journal_writer.op': 'effects',
        'journal_writer.pending': 1
      }
    })
  } finally {
    report.stopWatching()
    vi.useRealTimers()
  }
})
