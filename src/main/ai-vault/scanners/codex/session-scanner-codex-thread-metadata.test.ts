import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { readCodexStateDbIndexedThreads } from '../../../codex/history/index/codex-state-db'
import SyncDatabase from '../../../sqlite/sync-database'
import { resetSessionParseCacheForTests } from '../../parse-cache/session-parse-cache-store'
import {
  isolatedScanRoots,
  writeJsonlFile
} from '../../scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../../session-scanner'

vi.mock('../../../foreign-sqlite-readers/codex-history-metadata-reader', () => ({
  readCodexHistoryMetadata: async (home: string, ids: readonly string[]) => {
    const result = readCodexStateDbIndexedThreads(home, null, ids, true)
    return result.kind === 'ok' ? result.metadata : undefined
  }
}))

it('uses the current Codex folder and saved title without overwriting the cached transcript', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-codex-moved-'))
  const id = '019f0000-1111-7222-8333-444444444444'
  const sessions = join(home, 'sessions')
  const path = join(sessions, '2026', '05', '01', `rollout-2026-05-01T10-00-00-${id}.jsonl`)
  const scan = async (cwd: string) =>
    (
      await scanAiVaultSessions({
        ...isolatedScanRoots(home),
        codexSessionsDir: sessions,
        defaultCodexHomeDir: home,
        platform: 'linux',
        scopeOnly: true,
        scopePaths: [cwd]
      })
    ).sessions
  try {
    const timestamp = '2026-05-01T10:00:00.000Z'
    await writeJsonlFile(path, [
      { timestamp, type: 'session_meta', payload: { id, cwd: '/before' } },
      { timestamp, type: 'event_msg', payload: { type: 'user_message', message: 'Count the cups' } }
    ])
    expect(await scan('/before')).toMatchObject([{ title: 'Count the cups' }])
    const dbPath = join(home, 'state_5.sqlite')
    const db = new SyncDatabase(dbPath)
    try {
      db.exec(
        'CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT, title TEXT, first_user_message TEXT, updated_at INTEGER)'
      )
      db.prepare(
        "INSERT INTO threads VALUES (?, ?, '/after', 'Workshop', 'Count the cups', 1800000000)"
      ).run(id, path)
    } finally {
      db.close()
    }
    expect(await scan('/after')).toMatchObject([
      {
        cwd: '/after',
        title: 'Workshop',
        titleKind: 'named',
        resumeCommand: expect.stringContaining('/after')
      }
    ])
    expect(await scan('/before')).toEqual([])
    await rm(dbPath)
    expect(await scan('/before')).toMatchObject([{ title: 'Count the cups', cwd: '/before' }])
  } finally {
    resetSessionParseCacheForTests()
    await rm(home, { recursive: true, force: true })
  }
})
