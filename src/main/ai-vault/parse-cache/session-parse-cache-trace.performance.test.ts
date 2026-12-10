import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { setActiveSink } from '../../observability/tracer'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import {
  isolatedScanRoots,
  writeJsonlFile
} from '../scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../session-scanner'
import {
  flushSessionParseCachePersist,
  initSessionParseCachePersistence,
  resetSessionParseCachePersistenceForTests
} from './session-parse-cache-persistence'
import { resetSessionParseCacheForTests } from './session-parse-cache-store'

it.each([5, 50])('reports one SQLite span when a scan reuses %i persisted rows', async (rows) => {
  const root = await mkdtemp(join(tmpdir(), 'orca-parse-cache-trace-'))
  const roots = isolatedScanRoots(root)
  const options = { ...roots, unlimited: true }
  const persistence = { filePath: join(root, 'session-parse-cache.json'), appVersion: 'test' }
  try {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    for (let index = 0; index < rows; index++) {
      const sessionId = `aaaaaaaa-bbbb-4ccc-8ddd-${String(index).padStart(12, '0')}`
      await writeJsonlFile(join(roots.claudeProjectsDir, 'project', `${sessionId}.jsonl`), [
        {
          type: 'user',
          sessionId,
          timestamp: '2026-10-01T10:00:00.000Z',
          cwd: root,
          message: { role: 'user', content: `Question ${index}` }
        }
      ])
    }
    initSessionParseCachePersistence(persistence)
    await scanAiVaultSessions(options)
    await flushSessionParseCachePersist()
    resetSessionParseCachePersistenceForTests()
    resetSessionParseCacheForTests()
    initSessionParseCachePersistence(persistence)

    const records: unknown[] = []
    setActiveSink({ push: (record) => records.push(record), flush() {}, close() {} })
    expect((await scanAiVaultSessions(options)).sessions).toHaveLength(rows)
    const spans = records.filter(isRecord)
    const scan = spans.find((span) => span.name === 'aiVault.scan')
    expect(scan).toMatchObject({ attributes: { reused: rows, fullParses: 0 } })
    expect(spans.filter((span) => span.name === 'aiVault.parseCache.sqlite')).toMatchObject([
      { attributes: { operation: 'prune' } },
      {
        traceId: scan?.traceId,
        parentSpanId: scan?.spanId,
        attributes: {
          operation: 'scan',
          rowAttempts: rows,
          errors: 0,
          sqliteMs: expect.any(Number)
        }
      }
    ])
  } finally {
    vi.useRealTimers()
    setActiveSink(null)
    resetSessionParseCachePersistenceForTests()
    resetSessionParseCacheForTests()
    await rm(root, { recursive: true, force: true })
  }
})
