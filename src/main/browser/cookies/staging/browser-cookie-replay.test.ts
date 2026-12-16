import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getOrcaProfileBrowserPartitionSegment } from '../../../../shared/orca-profiles/orca-profiles'
import { createChromiumCookieTestDatabase } from '../browser-cookie-import-test-database'
import { withCookieReplayScratch } from './browser-cookie-replay-scratch'
import { applyPendingBrowserCookieImports } from './browser-session-cookie-staging'

let userData: string
vi.mock('electron', () => ({ app: { getPath: () => userData } }))

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'orca-cookie-replay-'))
})
afterEach(() => {
  rmSync(userData, { recursive: true, force: true })
})

it('cleans abandoned unfiltered snapshots even without a pending stage, preserving unrelated jars', async () => {
  const partitions = join(userData, 'Partitions')
  const abandoned = join(
    partitions,
    `.orca-cookie-replay-${getOrcaProfileBrowserPartitionSegment('local')}`,
    'orca-cookie-import-stale'
  )
  const other = join(partitions, 'orca-cookie-import-unrelated')
  for (const directory of [abandoned, other]) {
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'Cookies'), 'db')
    writeFileSync(join(directory, 'Cookies-wal'), 'wal')
  }
  await withCookieReplayScratch('local')
  expect(existsSync(abandoned)).toBe(false)
  expect(readFileSync(join(other, 'Cookies-wal'), 'utf8')).toBe('wal')
})

it('retries a rolled-back replay and never resurrects a signed-out row after commit', async () => {
  const metadataPath = join(userData, 'meta.json')
  const livePath = join(userData, 'Partitions', 'test', 'Cookies')
  const staged = join(userData, 'staged')
  const replay = () =>
    withCookieReplayScratch('local', (tempRoot) =>
      applyPendingBrowserCookieImports({
        resolveMetadataPath: () => metadataPath,
        defaultPartition: 'persist:test',
        activeOrcaProfileId: 'local',
        tempRoot
      })
    )
  const source = createChromiumCookieTestDatabase(staged, [
    { name: 'sid', value: 'new' },
    { name: 'outside', domain: '.example.org', value: 'excluded' }
  ])
  source.exec(`CREATE TABLE orca_cookie_import_scope (domain TEXT, format_version INTEGER);
    INSERT INTO orca_cookie_import_scope VALUES ('example.com', 1)`)
  source.close()
  const backup = join(userData, 'backup')
  copyFileSync(staged, backup)
  writeFileSync(metadataPath, JSON.stringify({ pendingCookieDbPath: staged }))
  const initial = createChromiumCookieTestDatabase(livePath, [{ name: 'sid', value: 'old' }])
  initial.exec(
    `CREATE TRIGGER interrupt BEFORE INSERT ON cookies BEGIN SELECT RAISE(ABORT, 'interrupted'); END`
  )
  initial.close()
  await replay()
  const pending = readFileSync(metadataPath, 'utf8')
  expect(JSON.parse(pending).pendingCookieImports['persist:test']).toMatchObject({
    format: 'replaying-v1',
    replayId: expect.any(String)
  })
  const live = new DatabaseSync(livePath)
  try {
    const rows = () => live.prepare('SELECT value FROM cookies').all()
    expect(rows()).toEqual([{ value: 'old' }])
    live.exec('DROP TRIGGER interrupt')
    await replay()
    expect(rows()).toEqual([{ value: 'new' }])
    live.exec('DELETE FROM cookies')
    // Crash after COMMIT but before the stage and its metadata were removed.
    copyFileSync(backup, staged)
    writeFileSync(metadataPath, pending)
    await replay()
    expect(rows()).toEqual([])
    expect(existsSync(staged)).toBe(false)
  } finally {
    live.close()
  }
})
