import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type {
  AiVaultListResult,
  AiVaultScanIssue
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import SyncDatabase from '../../sqlite/sync-database'
import { historySession } from '../structured-sessions/structured-session-ownership.test-support'
import { SessionIndexStore } from './session-index-store'

const denied: AiVaultScanIssue = {
  agent: 'codex',
  path: '/history',
  message: 'EACCES',
  unreadableDirectory: true,
  kind: 'scope'
}
const query = { limit: 1, scopePaths: ['/work'], scopeOnly: true, fullScopes: ['full'] }
const row = (id: string) => historySession({ id, filePath: `/history/${id}`, cwd: '/work' })
const list = (
  sessions: AiVaultListResult['sessions'],
  issues: AiVaultScanIssue[] = []
): AiVaultListResult => ({
  sessions,
  issues,
  scannedAt: '2026-08-01T00:00:00.000Z'
})

it('combines partial project and full scans by verified observation order and respects covered deletions', () => {
  const store = new SessionIndexStore(':memory:')
  const save = (scope: string, result: AiVaultListResult) =>
    store.record(scope, result, store.beginScan(scope), query)
  const a = row('a')
  const b = row('b')
  try {
    save('project', list([a]))
    save('full', list([b]))
    const refresh = (sessions: AiVaultListResult['sessions'] = []) =>
      save('project', list(sessions, [denied]))
    // A full top-one snapshot found b; it cannot disprove the project's older a.
    expect(refresh().sessions).toEqual([a, b])
    const freshB = { ...b, totalTokens: 11 }
    expect(refresh([freshB]).sessions).toEqual([freshB, a])
    expect(
      refresh()
        .sessions.map((s) => [s.id, s.totalTokens])
        .sort()
    ).toEqual([
      ['a', 0],
      ['b', 11]
    ])

    save('project', list([a]))
    expect(refresh().sessions).toEqual([a])
    expect(refresh().sessions).toEqual([a])
    // This full list saw the actual directory empty after the last known presence.
    save('full', list([]))
    expect(refresh().sessions).toEqual([])
  } finally {
    store.close()
  }
})

it('bypasses stale warm reads across restart and skips damaged candidates during recovery', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-partial-history-'))
  const path = join(directory, 'catalog.db')
  let store = new SessionIndexStore(path)
  const save = (scope: string, result: AiVaultListResult) =>
    store.record(scope, result, store.beginScan(scope), {
      ...query,
      fullScopes: ['broken', 'full']
    })
  try {
    const a = row('a')
    save('project', list([a]))
    save('project', list([], [{ agent: 'codex', path: a.filePath, message: 'read failed' }]))
    store.close()
    store = new SessionIndexStore(path)
    expect(store.read('project')).toBeNull()
    expect(save('project', list([], [denied])).sessions).toEqual([a])
    expect(store.read('project')?.issues).toEqual([denied])

    const b = row('b')
    save('broken', list([a]))
    save('full', list([b]))
    const raw = new SyncDatabase(path)
    try {
      raw.exec("UPDATE rows SET body='{}' WHERE scope IN ('project','broken')")
      expect(save('project', list([], [denied])).sessions).toEqual([b])
    } finally {
      raw.close()
    }
    save('project', list([]))
    expect(store.read('project')).toMatchObject({ sessions: [], issues: [] })
  } finally {
    store.close()
    await rm(directory, { recursive: true, force: true })
  }
})
