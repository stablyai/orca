import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./session-scanner-orca-journal-worker', async (importOriginal) =>
  (await import('./session-scanner-orca-journal-worker.test-fixture')).realOrcaJournalWorker(
    await importOriginal()
  )
)
vi.mock('../opencode/reader-transport/session-scanner-opencode-sqlite-shared-client', async () => {
  const { OpenCodeSqliteWorkerClient } =
    await import('../opencode/reader-transport/session-scanner-opencode-sqlite-worker-client')
  const { handleOpenCodeSqliteRequest } =
    await import('../opencode/reader-transport/session-scanner-opencode-sqlite-dispatch')
  const { inProcessWorker } = await import('../../../worker-threads/in-process-worker.test-fixture')
  const client = new OpenCodeSqliteWorkerClient({
    workerFactory: inProcessWorker(handleOpenCodeSqliteRequest).factory
  })
  return { getNativeOpenCodeSqliteClient: async () => client }
})

import { disposeRealOrcaJournalWorker } from './session-scanner-orca-journal-worker.test-fixture'
import { getNativeOpenCodeSqliteClient } from '../opencode/reader-transport/session-scanner-opencode-sqlite-shared-client'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { resetSessionParseCacheForTests } from '../../parse-cache/session-parse-cache-store'
import {
  isolatedScanRoots,
  writeOpenCode2SqliteFixture
} from '../../scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../../session-scanner'
import { resetTranscriptConsumersForTests } from '../../transcripts/session-transcript-consumers'
import { makeRecord, seedJournalDb } from './session-scanner-orca-journal-seed.test-fixture'

describe('Orca journal OpenCode / OpenCode 2 deduplication (#72981)', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-journal-opencode-'))
    resetSessionParseCacheForTests()
    resetTranscriptConsumersForTests()
    setStructuredAgentSessionHost(null)
  })

  afterEach(async () => {
    resetSessionParseCacheForTests()
    resetTranscriptConsumersForTests()
    setStructuredAgentSessionHost(null)
    await rm(root, { recursive: true, force: true })
  })

  afterAll(async () => {
    disposeRealOrcaJournalWorker()
    const client = await getNativeOpenCodeSqliteClient()
    client.dispose()
  })

  it.each([
    ['unlimited', { unlimited: true }],
    ['capped', { limit: 10, limitPerAgent: 1 }]
  ])(
    'lists an opencode journal chat stored natively as opencode2 only once (%s)',
    async (_mode, limits) => {
      const baseRoots = isolatedScanRoots(root)
      const dbPath = await writeOpenCode2SqliteFixture(root)
      const worktreePath = '/tmp/opencode2'
      seedJournalDb(baseRoots.orcaJournalDbPath, [
        {
          record: makeRecord({
            sessionId: 'orca-opencode-shared',
            provider: 'opencode',
            workspaceId: `repo-1::${worktreePath}`,
            launchDirectory: worktreePath,
            handle: { transport: 'acp', agent: 'opencode', nativeId: 'opencode2-session' }
          }),
          lastActivityAt: 1_775_000_025_000,
          lastSequence: 10,
          messages: [{ itemId: 'm1', ordinal: 1, role: 'user', text: 'OpenCode 2 title' }]
        }
      ])

      const scanned = await scanAiVaultSessions({
        ...baseRoots,
        opencodeDbPaths: [dbPath],
        ...limits
      })
      const shared = scanned.sessions.filter((session) => session.sessionId === 'opencode2-session')
      expect(shared.map((session) => session.agent)).toEqual(['opencode2'])
    }
  )
})
