// What a checkpoint records about its folder: where its drive letter led, its clock and its files.
import { execFileSync } from 'node:child_process'
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { migrateJournalDomainSchema } from '../agent-session-journal/database/journal-domain-schema'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import type * as CheckpointEnv from './git/git-checkpoint-env'
import type * as FolderTarget from './rewind-checkpoint-folder-target'
import type { RewindCheckpointRow } from './rewind-checkpoint-schema'
import { RewindCheckpointService, turnCheckpointRef } from './rewind-checkpoint-service'
import { sqliteCheckpointStorage } from './rewind-checkpoint-sqlite-storage.test-fixture'

installRealWorkerThreadChildProcesses()

const target = vi.hoisted(() => ({
  read: async (): Promise<string | undefined> => undefined
}))
vi.mock('./rewind-checkpoint-folder-target', async (importOriginal) => ({
  ...(await importOriginal<typeof FolderTarget>()),
  readRewindCheckpointFolderTarget: () => target.read()
}))

const folderLookup = vi.hoisted((): { exitCode: number } => ({ exitCode: 0 }))
vi.mock('./git/git-checkpoint-env', async (importOriginal) => {
  const actual = await importOriginal<typeof CheckpointEnv>()
  return {
    ...actual,
    runCheckpointGit: async (...args: Parameters<typeof actual.runCheckpointGit>) =>
      folderLookup.exitCode !== 0 && args[1].includes('--show-prefix')
        ? { exitCode: folderLookup.exitCode, stdout: '', stderr: '' }
        : actual.runCheckpointGit(...args)
  }
})

// How Windows sees a distro: other devices, symlinks it cannot follow, file times that do not stick.
const disk = vi.hoisted(
  (): { otherDevice: string[]; unfollowedLink: string | null; ignoresIndexTime: boolean } => ({
    otherDevice: [],
    unfollowedLink: null,
    ignoresIndexTime: false
  })
)
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const assertReachable = (file: string) => {
    if (disk.unfollowedLink !== null && file.startsWith(disk.unfollowedLink)) {
      throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' })
    }
  }
  const mocked = {
    ...actual,
    lstat: async (file: string, options: { bigint: true }) => {
      assertReachable(file)
      return actual.lstat(file, options)
    },
    realpath: async (file: string) => {
      assertReachable(file)
      return actual.realpath(file)
    },
    stat: async (file: string, options: { bigint: true }) => {
      assertReachable(file)
      const stats = await actual.stat(file, options)
      if (disk.otherDevice.includes(file)) {
        stats.dev += 1n
      }
      return stats
    },
    utimes: async (...args: Parameters<typeof actual.utimes>) => {
      if (!(disk.ignoresIndexTime && String(args[0]).includes('orca-checkpoint-index-'))) {
        await actual.utimes(...args)
      }
    }
  }
  return { ...mocked, default: mocked }
})

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  target.read = async () => undefined
  folderLookup.exitCode = 0
  disk.otherDevice = []
  disk.unfollowedLink = null
  disk.ignoresIndexTime = false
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

function wslRepository(root: string) {
  const repo = path.join(root, 'repo')
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: repo,
      encoding: 'utf8'
    })
  const { db, storage } = openStorage()
  const service = new RewindCheckpointService(storage, { warn: () => {}, error: () => {} })
  const isWorkspaceBusy = async () => false
  const chat = { sessionId: 'chat', itemId: 'one' }
  return {
    db,
    repo,
    git,
    preflight: () => service.preflightRestoreForRewind({ ...chat, isWorkspaceBusy }),
    capture: (cwd: string) => service.captureTurnBaseline({ ...chat, cwd, wslDistro: 'Ubuntu' }),
    restore: () => service.restoreForRewind({ ...chat, operationId: 'op', isWorkspaceBusy })
  }
}

it.skipIf(process.platform === 'win32')(
  "removes the agent's files and keeps the user's in a distro folder reached through a symlink",
  async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-wsl-clock-')))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const { db, repo, git, capture, preflight, restore } = wslRepository(root)
    const uploads = path.join(repo, 'app', 'uploads')
    await mkdir(uploads, { recursive: true })
    await writeFile(path.join(uploads, 'photo.txt'), 'photo\n')
    await writeFile(path.join(repo, 'app', 'code.txt'), 'code\n')
    await writeFile(path.join(repo, '.gitignore'), 'uploads/\n')
    await writeFile(path.join(repo, 'app', 'notes.txt'), 'notes\n')
    git('init', '-q')
    const exclude = path.join(repo, '.git', 'info', 'exclude')
    await mkdir(path.dirname(exclude), { recursive: true })
    await writeFile(exclude, 'notes.txt\n')
    git('add', '.')
    git('commit', '-qm', 'initial')
    const link = path.join(root, 'link')
    const pointLinkAt = async (folder: string) => {
      await rm(link, { force: true })
      await symlink(folder, link)
    }
    await pointLinkAt(path.join(repo, 'app'))
    disk.otherDevice = ['/tmp', tmpdir()]
    disk.unfollowedLink = link

    await capture(link)
    await rename(uploads, path.join(repo, 'app', 'storage'))
    await writeFile(exclude, '')
    await writeFile(path.join(repo, 'app', 'code.txt'), 'agent\n')
    await writeFile(path.join(repo, 'app', 'new.txt'), 'agent\n')

    // Windows calls the agent's file missing, but Git still lists it.
    disk.unfollowedLink = path.join(repo, 'app', 'new.txt')
    await expect(restore()).resolves.toEqual({ ok: false, reason: 'file-restore-failed' })
    disk.unfollowedLink = link
    await expect(readFile(path.join(repo, 'app', 'code.txt'), 'utf8')).resolves.toBe('agent\n')

    // wsl.exe's own failure.
    folderLookup.exitCode = 4294967295
    await expect(restore()).resolves.toEqual({ ok: false, reason: 'file-restore-failed' })
    folderLookup.exitCode = 0
    await expect(readFile(path.join(repo, 'app', 'code.txt'), 'utf8')).resolves.toBe('agent\n')

    const worktree = path.join(root, 'worktree')
    git('worktree', 'add', '-q', worktree)
    await writeFile(path.join(worktree, 'app', 'draft.txt'), 'draft\n')
    await pointLinkAt(path.join(worktree, 'app'))
    await expect(preflight()).resolves.toBe('folder-changed')
    await expect(restore()).resolves.toEqual({ ok: false, reason: 'folder-changed' })
    await expect(readFile(path.join(worktree, 'app', 'draft.txt'), 'utf8')).resolves.toBe('draft\n')
    await pointLinkAt(path.join(repo, 'app'))

    // A checkpoint from before the folder behind the link was recorded.
    const setFolderTarget = db.prepare('UPDATE journal_rewind_checkpoints SET linked_folder = ?')
    setFolderTarget.run(null)
    await expect(restore()).resolves.toEqual({ ok: false, reason: 'folder-changed' })
    setFolderTarget.run(path.join(repo, 'app'))

    await expect(restore()).resolves.toEqual({ ok: true })
    await expect(readFile(path.join(repo, 'app', 'new.txt'))).rejects.toThrow('ENOENT')
    await expect(readFile(path.join(repo, 'app', 'code.txt'), 'utf8')).resolves.toBe('code\n')
    await expect(readFile(path.join(repo, 'app', 'storage', 'photo.txt'), 'utf8')).resolves.toBe(
      'photo\n'
    )
    await expect(readFile(path.join(repo, 'app', 'notes.txt'), 'utf8')).resolves.toBe('notes\n')
  }
)

it.skipIf(process.platform === 'win32')(
  "captures a same-size edit from the index's second when the scratch index cannot keep its time",
  async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-wsl-index-time-')))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const { repo, git, capture } = wslRepository(root)
    const file = path.join(repo, 'file.txt')
    await mkdir(repo)
    await writeFile(file, 'before\n')
    await utimes(file, 1_700_000_000, 1_700_000_000)
    git('init', '-q')
    // Leaves only the time and size to tell the edit by.
    git('config', 'core.checkStat', 'minimal')
    git('config', 'core.trustctime', 'false')
    git('add', '.')
    git('commit', '-qm', 'initial')
    await writeFile(file, 'edited\n')
    await utimes(file, 1_700_000_000, 1_700_000_000)
    await utimes(path.join(repo, '.git', 'index'), 1_700_000_000.5, 1_700_000_000.5)
    disk.ignoresIndexTime = true

    await capture(repo)

    expect(git('show', `${turnCheckpointRef('chat', 'one')}:file.txt`)).toBe('edited\n')
  }
)
