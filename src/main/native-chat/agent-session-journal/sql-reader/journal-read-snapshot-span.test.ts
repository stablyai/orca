import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiVaultScanIssue } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { setActiveSink } from '../../../observability/tracer'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import type { OrcaJournalSqliteRequest } from '../../../ai-vault/scanners/orca-journal/orca-journal-sqlite-protocol'
import { OrcaJournalSqliteWorkerClient } from '../../../ai-vault/scanners/orca-journal/session-scanner-orca-journal-worker'
import { measureJournalReaderReply } from './journal-sql-reader-reply-limit'
import {
  JOURNAL_READ_SNAPSHOT_SLOW_MS,
  recordLongJournalReadSnapshot,
  reportSlowReaderReply,
  SlowSnapshotTimer
} from './journal-read-snapshot-span'

afterEach(() => {
  setActiveSink(null)
  vi.restoreAllMocks()
})

function collectSpans(): { name: string; attributes: Record<string, unknown> }[] {
  const spans: { name: string; attributes: Record<string, unknown> }[] = []
  setActiveSink({
    push(record) {
      if (
        typeof record === 'object' &&
        record !== null &&
        'name' in record &&
        typeof record.name === 'string' &&
        'attributes' in record &&
        typeof record.attributes === 'object' &&
        record.attributes !== null
      ) {
        spans.push({
          name: record.name,
          attributes: Object.fromEntries(Object.entries(record.attributes))
        })
      }
    },
    flush() {},
    close() {}
  })
  return spans
}

describe('journal read snapshot slow span', () => {
  it('records a span only when duration meets or exceeds 5 s', () => {
    const spans = collectSpans()
    recordLongJournalReadSnapshot(
      'reader-pool',
      JOURNAL_READ_SNAPSHOT_SLOW_MS - 1,
      'domain-history'
    )
    recordLongJournalReadSnapshot('fork-capture', JOURNAL_READ_SNAPSHOT_SLOW_MS, 'fork-next')
    recordLongJournalReadSnapshot('ai-vault-discover', 7_432.6, 'orcaJournalDiscover')

    expect(spans).toHaveLength(2)
    expect(spans[0]).toMatchObject({
      name: 'agentSession.journal-read-snapshot-slow',
      attributes: {
        kind: 'agent-session',
        'journal_read.owner': 'fork-capture',
        'journal_read.duration_ms': 5_000,
        'journal_read.operation': 'fork-next'
      }
    })
    expect(spans[1]).toMatchObject({
      name: 'agentSession.journal-read-snapshot-slow',
      attributes: {
        kind: 'agent-session',
        'journal_read.owner': 'ai-vault-discover',
        'journal_read.duration_ms': 7_433,
        'journal_read.operation': 'orcaJournalDiscover'
      }
    })
  })

  it('emits the slow-snapshot span from AI Vault worker responses and recovers after worker death', async () => {
    const spans = collectSpans()
    let calls = 0
    const worker = inProcessWorker((request: OrcaJournalSqliteRequest) => ({
      id: request.id,
      ok: true,
      kind: 'orcaJournalDiscover',
      value: { rows: [], issues: [] },
      maxSnapshotMs: 6_250
    }))
    worker.controls.crashesOn = () => ++calls === 1
    const client = new OrcaJournalSqliteWorkerClient({
      log: () => {},
      workerFactory: worker.factory
    })

    try {
      const firstIssues: AiVaultScanIssue[] = []
      expect(await client.discover({ dbPath: '/tmp/test.db', issues: firstIssues })).toEqual([])
      expect(firstIssues).toHaveLength(1)
      expect(spans).toHaveLength(0)

      const secondIssues: AiVaultScanIssue[] = []
      expect(await client.discover({ dbPath: '/tmp/test.db', issues: secondIssues })).toEqual([])
      expect(secondIssues).toEqual([])
      expect(spans).toHaveLength(1)
      expect(spans[0]).toMatchObject({
        name: 'agentSession.journal-read-snapshot-slow',
        attributes: {
          'journal_read.owner': 'ai-vault-discover',
          'journal_read.duration_ms': 6_250,
          'journal_read.operation': 'orcaJournalDiscover'
        }
      })
    } finally {
      client.dispose()
    }
  })

  it('tracks full fork capture lifetime from fork-prepare through sourceReleased and failure', () => {
    const spans = collectSpans()
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)

    const timer = new SlowSnapshotTimer()
    timer.start({ kind: 'fork-prepare' })
    now += 4_000
    expect(timer.attach({ type: 'fork-prepared', id: 1 }).snapshotMs).toBeUndefined()

    timer.start({ kind: 'fork-next' })
    now += 2_000
    const released = timer.attach({
      type: 'fork-next',
      id: 2,
      result: { kind: 'progress', sourceReleased: true }
    })
    expect(released.snapshotMs).toBe(6_000)
    expect(released.snapshotOwner).toBe('fork-capture')
    reportSlowReaderReply(released, 'fork-next')

    // Releasing after sourceReleased must not emit a duplicate span.
    timer.start({ kind: 'fork-release' })
    now += 1_000
    expect(timer.attach({ type: 'released', id: 3 }).snapshotMs).toBeUndefined()

    // A slow fork-prepare failure (no reply id / operationKind) still reports fork-capture.
    timer.start({ kind: 'fork-prepare' })
    now += 5_500
    const failed = timer.attach({ type: 'failed' })
    expect(failed.snapshotMs).toBe(5_500)
    expect(failed.snapshotOwner).toBe('fork-capture')
    reportSlowReaderReply(failed)

    expect(spans).toHaveLength(2)
    expect(spans[0].attributes).toMatchObject({
      'journal_read.owner': 'fork-capture',
      'journal_read.duration_ms': 6_000
    })
    expect(spans[1].attributes).toMatchObject({
      'journal_read.owner': 'fork-capture',
      'journal_read.duration_ms': 5_500
    })
  })

  it('preserves slow-snapshot telemetry when measureJournalReaderReply rejects an oversized reply', () => {
    const spans = collectSpans()
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)

    const timer = new SlowSnapshotTimer()
    timer.start({ kind: 'point' })
    now += 6_100
    const { reply: limited } = measureJournalReaderReply(
      {
        type: 'legacy-compare',
        id: 7,
        result: { error: 'x'.repeat(2_048) }
      },
      128
    )
    expect(limited.type).toBe('failed')
    const timed = timer.attach(limited)
    expect(timed.snapshotMs).toBe(6_100)
    reportSlowReaderReply(timed, 'point')
    expect(spans).toHaveLength(1)
    expect(spans[0].attributes).toMatchObject({
      'journal_read.owner': 'reader-pool',
      'journal_read.duration_ms': 6_100,
      'journal_read.operation': 'point'
    })
  })
})
