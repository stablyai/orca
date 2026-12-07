import { afterEach, describe, expect, it } from 'vitest'
import { setActiveSink } from '../../observability/tracer'
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import type { OrcaJournalSqliteRequest } from '../../ai-vault/scanners/orca-journal/orca-journal-sqlite-protocol'
import { OrcaJournalSqliteWorkerClient } from '../../ai-vault/scanners/orca-journal/session-scanner-orca-journal-worker'
import {
  JOURNAL_READ_SNAPSHOT_SLOW_MS,
  recordLongJournalReadSnapshot
} from './journal-read-snapshot-span'

afterEach(() => {
  setActiveSink(null)
})

function collectSpans(): { name: string; attributes: Record<string, unknown> }[] {
  const spans: { name: string; attributes: Record<string, unknown> }[] = []
  setActiveSink({
    push(record) {
      const span = record as { name: string; attributes: Record<string, unknown> }
      spans.push({ name: span.name, attributes: span.attributes })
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
      const firstIssues: { kind: string; path: string }[] = []
      expect(
        await client.discover({ dbPath: '/tmp/test.db', issues: firstIssues as never })
      ).toEqual([])
      expect(firstIssues).toHaveLength(1)
      expect(spans).toHaveLength(0)

      const secondIssues: { kind: string; path: string }[] = []
      expect(
        await client.discover({ dbPath: '/tmp/test.db', issues: secondIssues as never })
      ).toEqual([])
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
})
