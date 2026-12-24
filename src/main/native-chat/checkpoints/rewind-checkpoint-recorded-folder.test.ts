// Where a checkpoint's drive letter led must survive the database and decide which snapshot is reused.
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, realpath, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { migrateJournalDomainSchema } from '../agent-session-journal/journal-domain-schema'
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

it("saves where the letter led in a released build's table, and keeps that build's checkpoints", async () => {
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
    status: 'ready',
    capturedAt: 2
  }
  await storage.write({ kind: 'upsert', row })
  const lookup = (itemId: string) => storage.read({ kind: 'lookup', sessionId: 'chat', itemId })

  await expect(lookup('new')).resolves.toMatchObject({ folderTarget: '\\\\nas\\one' })
  await expect(lookup('released')).resolves.toMatchObject({
    checkpointRef: 'refs/released',
    folderTarget: null,
    status: 'ready'
  })

  await storage.write({ kind: 'upsert', row: { ...row, folderTarget: '\\\\nas\\two' } })
  await expect(lookup('new')).resolves.toMatchObject({ folderTarget: '\\\\nas\\two' })
})

it('takes a new snapshot when the letter leads to a look-alike copy, instead of reusing the last', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-letter-capture-')))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const [letter, copy] = [path.join(root, 'letter'), path.join(root, 'copy')]
  // Same size and time in both folders: only where the letter leads tells them apart.
  const writeOld = async (folder: string, text: string) => {
    await writeFile(path.join(folder, 'file.txt'), text)
    await utimes(path.join(folder, 'file.txt'), 1_700_000_000, 1_700_000_000)
  }
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: letter,
      encoding: 'utf8'
    })
  await mkdir(letter)
  await writeOld(letter, 'first\n')
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'initial')
  const service = new RewindCheckpointService(openStorage().storage, {
    warn: () => {},
    error: () => {}
  })
  const capture = (itemId: string) =>
    service.captureTurnBaseline({ sessionId: 'chat', itemId, cwd: letter, wslDistro: null })
  const snapshot = (itemId: string) => git('show', `${turnCheckpointRef('chat', itemId)}:file.txt`)

  target.read = async () => '//nas/one'
  await capture('one')
  await cp(letter, copy, { recursive: true, preserveTimestamps: true })
  await writeOld(copy, 'other\n')
  await rename(letter, path.join(root, 'first'))
  await rename(copy, letter)
  target.read = async () => '//nas/two'
  await capture('two')

  expect(snapshot('one')).toBe('first\n')
  expect(snapshot('two')).toBe('other\n')
})
