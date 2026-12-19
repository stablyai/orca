import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeCodexStateDbBackfillStatus } from '../codex/history/index/codex-state-db-test-fixture'
import SyncDatabase from '../sqlite/sync-database'
import { inProcessWorker } from '../worker-threads/in-process-worker.test-fixture'
import * as presence from './foreign-sqlite-presence'
import { ForeignSqliteReaderClient } from './foreign-sqlite-reader-client'
import { handleForeignSqliteReaderRequest } from './foreign-sqlite-reader-dispatch'
import type { ForeignSqliteReaderRequest } from './foreign-sqlite-reader-protocol'

const WSL_HOME = '\\\\wsl.localhost\\Ubuntu\\home\\me\\.codex'

let hostHome: string
let client: ForeignSqliteReaderClient
beforeEach(() => {
  hostHome = mkdtempSync(join(tmpdir(), 'codex-state-db-lanes-'))
  writeCodexStateDbBackfillStatus(hostHome, 'complete')
  const worker = inProcessWorker<ForeignSqliteReaderRequest>(handleForeignSqliteReaderRequest)
  // A WSL read stuck on a saturated 9P never answers.
  worker.controls.hangsOn = (request) =>
    (request.kind === 'codexStateDbBackfill' || request.kind === 'codexGoneRunRollout') &&
    request.codexHomePath === WSL_HOME
  client = new ForeignSqliteReaderClient({ workerFactory: worker.factory, log: () => {} })
})
afterEach(() => {
  client.dispose()
  rmSync(hostHome, { recursive: true, force: true })
})

const request = (codexHomePath: string) => ({
  codexHomePath,
  sqliteHomeEnv: null,
  countSessions: true
})

describe('Codex state DB reader lanes', () => {
  it('keeps gone-run recovery available while transcript discovery stalls', async () => {
    const query = { sqliteHomeEnv: null, threadId: '019b1234-5678-7abc-def0-123456789abc' }
    const hung = client.readCodexGoneRunRollout({ ...query, codexHomePath: WSL_HOME }, 'discovery')
    await expect(
      client.readCodexGoneRunRollout({
        ...query,
        codexHomePath: join(realpathSync(hostHome), 'missing')
      })
    ).resolves.toEqual({ status: 'absent' })
    client.dispose()
    await expect(hung).resolves.toEqual({ status: 'unavailable' })
  })

  it('answers a host home while a WSL read hangs', async () => {
    const hung = client.readCodexStateDbBackfill(request(WSL_HOME), 0)
    await expect(client.readCodexStateDbBackfill(request(hostHome), 0)).resolves.toMatchObject({
      status: { kind: 'complete' },
      pending: 'not-pending'
    })
    client.dispose()
    await expect(hung).resolves.toBeNull()
  })

  it('reads a paused goal while unrelated database probes are stalled', async () => {
    const db = new SyncDatabase(join(hostHome, 'goals_1.sqlite'))
    db.exec(
      "CREATE TABLE thread_goals(thread_id, status); INSERT INTO thread_goals VALUES ('t', 'paused')"
    )
    db.close()

    const stalled = Promise.withResolvers<undefined>()
    const cursor = vi.spyOn(presence, 'probeCursorProfile').mockReturnValue(stalled.promise)
    const binder = vi
      .spyOn(presence, 'probeOpenCodeBinderSessions')
      .mockReturnValue(stalled.promise)
    const reads = [
      client.readCursorProfile(join(hostHome, 'cursor.db')),
      client.readOpenCodeBinderSessions(join(hostHome, 'opencode.db'), { ms: 0, id: '' })
    ]
    try {
      await expect(client.readCodexThreadGoalStatus(hostHome, null, 't')).resolves.toBe('paused')
    } finally {
      cursor.mockRestore()
      binder.mockRestore()
      stalled.resolve(undefined)
      await Promise.all(reads)
    }
  })
})
