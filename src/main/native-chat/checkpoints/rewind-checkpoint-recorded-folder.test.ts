// Where a checkpoint's drive letter led must survive the database and decide which snapshot is reused.
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, realpath, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { migrateJournalDomainSchema } from '../agent-session-journal/database/journal-domain-schema'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import type * as FolderTarget from './rewind-checkpoint-folder-target'
import type { RewindCheckpointRow } from './rewind-checkpoint-schema'
import { RewindCheckpointService, turnCheckpointRef } from './rewind-checkpoint-service'
import { sqliteCheckpointStorage } from './rewind-checkpoint-sqlite-storage.test-fixture'

installRealWorkerThreadChildProcesses()

const target = vi.hoisted(() => ({ read: async (): Promise<string | null> => null }))
vi.mock('./rewind-checkpoint-folder-target', async (importOriginal) => ({
  ...(await importOriginal<typeof FolderTarget>()),
  readRewindCheckpointFolderTarget: () => target.read()
}))

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

function openStorage() {
  const opened = sqliteCheckpointStorage()
  cleanups.push(() => opened.db.close())
  return opened
}

// The table as v1.4.322 creates it.
const RELEASED_TABLE = `
CREATE TABLE journal_rewind_checkpoints (
  session_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  checkpoint_ref TEXT NOT NULL,
  cwd TEXT NOT NULL,
  wsl_distro TEXT,
  git_common_dir TEXT,
  status TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  PRIMARY KEY(session_id, item_id)
) WITHOUT ROWID;
INSERT INTO journal_rewind_checkpoints
  VALUES ('chat', 'released', 'refs/released', 'W:\\app', NULL, 'W:\\app\\.git', 'ready', 1);`

it("saves where the letter led and the workspace's clock in a released build's table, and keeps that build's checkpoints", async () => {
  const { db, storage } = openStorage()
  db.exec('DROP TABLE journal_rewind_checkpoints')
  db.exec(RELEASED_TABLE)
  migrateJournalDomainSchema(db)
  const row: RewindCheckpointRow = {
    sessionId: 'chat',
    itemId: 'new',
    checkpointRef: 'refs/new',
    cwd: 'W:\\app',
    wslDistro: null,
    gitCommonDir: 'W:\\app\\.git',
    folderTarget: '\\\\nas\\one',
    workspaceClockMs: 1.5,
    status: 'ready',
    capturedAt: 2
  }
  await storage.write({ kind: 'upsert', row })
  const lookup = (itemId: string) => storage.read({ kind: 'lookup', sessionId: 'chat', itemId })

  await expect(lookup('new')).resolves.toMatchObject({
    folderTarget: '\\\\nas\\one',
    workspaceClockMs: 1.5
  })
  await expect(lookup('released')).resolves.toMatchObject({
    checkpointRef: 'refs/released',
    folderTarget: null,
    workspaceClockMs: null,
    status: 'ready'
  })

  await storage.write({ kind: 'upsert', row: { ...row, folderTarget: '\\\\nas\\two' } })
  await expect(lookup('new')).resolves.toMatchObject({ folderTarget: '\\\\nas\\two' })
})

it('takes a new snapshot when the letter leads to a copy of the folder, instead of reusing the last', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-letter-capture-')))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const [letter, copy] = [path.join(root, 'letter'), path.join(root, 'copy')]
  const file = path.join(letter, 'file.txt')
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: letter,
      encoding: 'utf8'
    })
  await mkdir(letter)
  await writeFile(file, 'committed\n')
  // No template: its info/exclude would differ by inode between the folders.
  git('init', '-q', '--template=')
  // Lets Git take the copied file for the same one, as reuse would.
  git('config', 'core.checkStat', 'minimal')
  git('config', 'core.trustctime', 'false')
  git('add', '.')
  git('commit', '-qm', 'initial')
  // Edited and old, so the capture keeps the index that reuse goes by.
  await writeFile(file, 'edited\n')
  await utimes(file, 1_700_000_000, 1_700_000_000)
  const service = new RewindCheckpointService(openStorage().storage, {
    warn: () => {},
    error: () => {}
  })
  const captured = async (itemId: string) => {
    await service.captureTurnBaseline({ sessionId: 'chat', itemId, cwd: letter, wslDistro: null })
    return git('rev-parse', turnCheckpointRef('chat', itemId))
  }

  target.read = async () => '//nas/one'
  const first = await captured('one')
  expect(await captured('same-folder')).toBe(first)
  await cp(letter, copy, { recursive: true, preserveTimestamps: true })
  await rename(letter, path.join(root, 'first'))
  await rename(copy, letter)
  target.read = async () => '//nas/two'

  expect(await captured('two')).not.toBe(first)
})
