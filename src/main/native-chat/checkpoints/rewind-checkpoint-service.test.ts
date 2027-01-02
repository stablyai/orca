import { execFile } from 'node:child_process'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from '../../sqlite/sync-database'
import { hasGitCheckpointRef } from './git/git-checkpoint-restore'
import {
  RewindCheckpointService,
  checkpointScopeRefPrefix,
  turnCheckpointRef
} from './rewind-checkpoint-service'
import {
  applyRewindCheckpointStorage,
  readRewindCheckpointStorage
} from './rewind-checkpoint-sqlite'
import { sqliteCheckpointStorage } from './rewind-checkpoint-sqlite-storage.test-fixture'
import { captureIndexStoreRoot } from './git/git-checkpoint-capture-index'
import { resolveLocalGitIndexPath } from './git/git-checkpoint-repo-probe'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'

installRealWorkerThreadChildProcesses()

const execFileAsync = promisify(execFile)

const cleanupDirs: string[] = []
const cleanupDbs: Database.Database[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const db of cleanupDbs.splice(0)) {
    db.close()
  }
  await Promise.all(
    cleanupDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {}))
  )
})

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  })
  return stdout.trim()
}

async function createRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-rewind-test-'))
  cleanupDirs.push(dir)
  await git(dir, ['init', '-b', 'main'])
  await writeFile(path.join(dir, 'tracked.txt'), 'v1\n', 'utf8')
  await writeFile(path.join(dir, 'keep.txt'), 'keep\n', 'utf8')
  await git(dir, ['add', '.'])
  await git(dir, ['commit', '-m', 'initial'])
  return dir
}

function createSqliteStorage() {
  const opened = sqliteCheckpointStorage()
  cleanupDbs.push(opened.db)
  return opened
}

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {}
}

const notBusy = async () => false

function startChat(cwd: string) {
  const service = new RewindCheckpointService(createSqliteStorage().storage, silentLogger)
  const capture = (itemId: string) =>
    service.captureTurnBaseline({ sessionId: 'sess-1', itemId, cwd, wslDistro: null })
  return { service, capture }
}

/** A global ignore rule could keep an untracked folder that the restore should decide on. */
function isolateProcessGitConfig(): void {
  vi.stubEnv('GIT_CONFIG_GLOBAL', process.platform === 'win32' ? 'NUL' : '/dev/null')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
}

async function fileExists(target: string): Promise<boolean> {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

describe('RewindCheckpointService', () => {
  it('captures and restores tracked edits, deletions, untracked files, and gitignore-hidden files without mutating HEAD or user index', async () => {
    const repo = await createRepo()
    const headBefore = await git(repo, ['rev-parse', 'HEAD'])
    const { storage } = createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)

    // Turn 1: clean HEAD fast path
    await service.captureTurnBaseline({
      sessionId: 'sess-1',
      itemId: 'orca:send:m1',
      cwd: repo,
      wslDistro: null
    })
    expect(await git(repo, ['rev-parse', 'HEAD'])).toBe(headBefore)

    // Simulate agent work in turn 1: edit tracked, delete tracked, add untracked + gitignore hiding a file
    await writeFile(path.join(repo, 'tracked.txt'), 'v2-agent\n', 'utf8')
    await rm(path.join(repo, 'keep.txt'))
    await writeFile(path.join(repo, 'notes.txt'), 'untracked\n', 'utf8')
    await writeFile(path.join(repo, '.gitignore'), 'hidden.tmp\n', 'utf8')
    await writeFile(path.join(repo, 'hidden.tmp'), 'secret-after-gitignore\n', 'utf8')

    // User stages an edit before turn 2; capture must not alter user's staged index
    await git(repo, ['add', 'tracked.txt'])
    const stagedBefore = await git(repo, ['diff', '--cached', '--name-only'])

    // Turn 2: dirty capture using kept scratch index
    await service.captureTurnBaseline({
      sessionId: 'sess-1',
      itemId: 'orca:send:m2',
      cwd: repo,
      wslDistro: null
    })
    expect(await git(repo, ['diff', '--cached', '--name-only'])).toBe(stagedBefore)

    // Turn 3: unchanged disk should copy turn 2's checkpoint ref
    await service.captureTurnBaseline({
      sessionId: 'sess-1',
      itemId: 'orca:send:m3',
      cwd: repo,
      wslDistro: null
    })
    expect(
      await hasGitCheckpointRef({ cwd: repo }, turnCheckpointRef('sess-1', 'orca:send:m3'))
    ).toBe(true)

    // Further edits during turn 3
    await writeFile(path.join(repo, 'tracked.txt'), 'v3-agent\n', 'utf8')
    await writeFile(path.join(repo, 'extra.txt'), 'extra\n', 'utf8')

    // Restore back to turn 1
    const restored = await service.restoreForRewind({
      sessionId: 'sess-1',
      itemId: 'orca:send:m1',
      operationId: 'op-1',
      isWorkspaceBusy: notBusy
    })
    expect(restored.ok).toBe(true)
    expect(await readFile(path.join(repo, 'tracked.txt'), 'utf8')).toBe('v1\n')
    expect(await readFile(path.join(repo, 'keep.txt'), 'utf8')).toBe('keep\n')
    expect(await fileExists(path.join(repo, 'notes.txt'))).toBe(false)
    expect(await fileExists(path.join(repo, '.gitignore'))).toBe(false)
    expect(await fileExists(path.join(repo, 'hidden.tmp'))).toBe(false)
    expect(await fileExists(path.join(repo, 'extra.txt'))).toBe(false)
    expect(await git(repo, ['rev-parse', 'HEAD'])).toBe(headBefore)
    expect(await git(repo, ['branch', '--show-current'])).toBe('main')
  })

  it.each(['false', 'true'])(
    'restores an edit whose size and time match a clean first turn (core.autocrlf=%s)',
    async (autocrlf) => {
      isolateProcessGitConfig()
      const repo = await createRepo()
      await git(repo, ['config', 'core.autocrlf', autocrlf])
      await git(repo, ['config', 'filter.lfs.clean', 'cat'])
      const file = path.join(repo, 'tracked.txt')
      const writeOld = async (text: string) => {
        await writeFile(file, text, 'utf8')
        await utimes(file, 1_000_000_000, 1_000_000_000)
      }
      await git(repo, ['config', 'core.trustctime', 'false'])
      await git(repo, ['config', 'core.checkStat', 'minimal'])
      await writeOld('seed')
      await git(repo, ['commit', '-am', 'seed'])
      const { service, capture } = startChat(repo)
      await capture('m1')
      await writeFile(file, 'intermediate', 'utf8')
      await git(repo, ['add', 'tracked.txt'])
      await writeOld('user')
      await capture('m2')
      await writeFile(file, 'agent', 'utf8')

      const target = { sessionId: 'sess-1', itemId: 'm2', operationId: 'op-1' }
      const restored = await service.restoreForRewind({ ...target, isWorkspaceBusy: notBusy })
      expect(restored.ok).toBe(true)
      expect(await readFile(file, 'utf8')).toBe('user')
    }
  )

  it.each([
    { subfolder: '', originalPutBack: false, stillIgnored: [] },
    { subfolder: 'app', originalPutBack: false, stillIgnored: [] },
    { subfolder: '', originalPutBack: true, stillIgnored: [] },
    { subfolder: 'app', originalPutBack: false, stillIgnored: ['mod.pyc'] }
  ])(
    'keeps a renamed ignored folder, which no checkpoint holds, but not a renamed tracked one ($subfolder, original put back: $originalPutBack, still ignored: $stillIgnored)',
    async ({ subfolder, originalPutBack, stillIgnored }) => {
      isolateProcessGitConfig()
      const workspace = path.join(await createRepo(), subfolder)
      // Git unquotes a listed path that starts with a quote, which Windows forbids in names.
      const manual = process.platform === 'win32' ? 'manual' : '"manual"'
      await mkdir(path.join(workspace, 'uploads'), { recursive: true })
      await writeFile(path.join(workspace, 'uploads', 'photo.txt'), 'photo\n', 'utf8')
      await writeFile(path.join(workspace, 'uploads', '.gitattributes'), '*.txt -text\n', 'utf8')
      // Git lists the files of a folder that holds an ignored one individually.
      for (const name of stillIgnored) {
        await writeFile(path.join(workspace, 'uploads', name), 'cache\n', 'utf8')
      }
      for (const folder of ['', 'uploads']) {
        await writeFile(path.join(workspace, folder, 'LICENSE'), 'license\n', 'utf8')
        await writeFile(path.join(workspace, folder, '__init__.py'), '', 'utf8')
      }
      await mkdir(path.join(workspace, 'web'))
      await writeFile(path.join(workspace, 'web', 'index.ts'), 'index\n', 'utf8')
      await writeFile(path.join(workspace, 'web', 'bundle.js'), 'bundle\n', 'utf8')
      await mkdir(path.join(workspace, 'docs'))
      await writeFile(path.join(workspace, 'docs', 'guide.txt'), 'guide\r\n', 'utf8')
      await writeFile(path.join(workspace, '.gitattributes'), '/docs/** text eol=crlf\n', 'utf8')
      await writeFile(
        path.join(workspace, '.gitignore'),
        'uploads/\n/web/bundle.js\n*.pyc\n',
        'utf8'
      )
      await git(workspace, ['add', '.'])
      await git(workspace, ['commit', '-m', 'ignore uploads'])
      const { storage } = createSqliteStorage()
      const service = new RewindCheckpointService(storage, silentLogger)
      await service.captureTurnBaseline({
        sessionId: 'sess-1',
        itemId: 'orca:send:m1',
        cwd: workspace,
        wslDistro: null
      })

      await rename(path.join(workspace, 'uploads'), path.join(workspace, 'storage'))
      await rename(path.join(workspace, 'docs'), path.join(workspace, manual))
      await rename(path.join(workspace, 'web'), path.join(workspace, 'site'))
      if (originalPutBack) {
        await git(workspace, ['checkout', '--', 'docs'])
      }
      // A running app keeps writing to a file it had before, such as a database.
      await writeFile(path.join(workspace, 'storage', 'photo.txt'), 'edited\n', 'utf8')
      // An unpacked archive or a package manager's clone is new but carries an old date.
      await writeFile(path.join(workspace, 'storage', 'unpacked.txt'), 'new\n', 'utf8')
      await utimes(path.join(workspace, 'storage', 'unpacked.txt'), new Date(0), new Date(0))

      const restored = await service.restoreForRewind({
        sessionId: 'sess-1',
        itemId: 'orca:send:m1',
        operationId: 'op-1',
        isWorkspaceBusy: notBusy
      })
      expect(restored.ok).toBe(true)
      expect((await readdir(path.join(workspace, 'storage')).catch(() => [])).toSorted()).toEqual([
        '.gitattributes',
        'LICENSE',
        '__init__.py',
        ...stillIgnored,
        'photo.txt'
      ])
      expect(await readFile(path.join(workspace, 'storage', 'photo.txt'), 'utf8')).toBe('edited\n')
      expect(await readdir(path.join(workspace, 'site'))).toEqual(['bundle.js'])
      expect(await readdir(path.join(workspace, 'web'))).toEqual(['index.ts'])
      expect(await readFile(path.join(workspace, 'docs', 'guide.txt'), 'utf8')).toBe('guide\r\n')
      expect(await fileExists(path.join(workspace, manual))).toBe(false)
    }
  )

  // Creating a symlink on Windows needs extra permissions.
  it.skipIf(process.platform === 'win32')(
    'rewinds a folder that was moved and replaced by a symlink to its new place',
    async () => {
      isolateProcessGitConfig()
      const repo = await createRepo()
      await mkdir(path.join(repo, 'docs'))
      await writeFile(path.join(repo, 'docs', 'guide.txt'), 'guide\n', 'utf8')
      await git(repo, ['add', '.'])
      await git(repo, ['commit', '-m', 'docs'])
      await writeFile(path.join(repo, 'docs', 'draft.txt'), 'never committed\n', 'utf8')
      const { storage } = createSqliteStorage()
      const service = new RewindCheckpointService(storage, silentLogger)
      await service.captureTurnBaseline({
        sessionId: 'sess-1',
        itemId: 'orca:send:m1',
        cwd: repo,
        wslDistro: null
      })

      await rename(path.join(repo, 'docs'), path.join(repo, 'manual'))
      await symlink('manual', path.join(repo, 'docs'))

      const restored = await service.restoreForRewind({
        sessionId: 'sess-1',
        itemId: 'orca:send:m1',
        operationId: 'op-1',
        isWorkspaceBusy: notBusy
      })
      expect(await readFile(path.join(repo, 'docs', 'draft.txt'), 'utf8')).toBe('never committed\n')
      expect(await readFile(path.join(repo, 'docs', 'guide.txt'), 'utf8')).toBe('guide\n')
      expect(restored.ok).toBe(true)
      expect((await lstat(path.join(repo, 'docs'))).isDirectory()).toBe(true)
      expect(await fileExists(path.join(repo, 'manual'))).toBe(false)
    }
  )

  it("keeps the user's files when it is unknown which files are older than the checkpoint", async () => {
    isolateProcessGitConfig()
    const repo = await createRepo()
    await mkdir(path.join(repo, 'uploads'))
    await writeFile(path.join(repo, 'uploads', 'photo.txt'), 'photo\n', 'utf8')
    await writeFile(path.join(repo, '.gitignore'), 'uploads/\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'ignore uploads'])
    const { storage, db } = createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)
    await service.captureTurnBaseline({
      sessionId: 'sess-1',
      itemId: 'orca:send:m1',
      cwd: repo,
      wslDistro: null
    })
    db.exec('UPDATE journal_rewind_checkpoints SET workspace_clock_ms = NULL')

    await rename(path.join(repo, 'uploads'), path.join(repo, 'storage'))
    await rename(path.join(repo, 'keep.txt'), path.join(repo, 'renamed.txt'))
    await writeFile(path.join(repo, 'tracked.txt'), 'agent\n', 'utf8')

    const restored = await service.restoreForRewind({
      sessionId: 'sess-1',
      itemId: 'orca:send:m1',
      operationId: 'op-1',
      isWorkspaceBusy: notBusy
    })
    expect(await readFile(path.join(repo, 'storage', 'photo.txt'), 'utf8')).toBe('photo\n')
    expect(await readFile(path.join(repo, 'tracked.txt'), 'utf8')).toBe('v1\n')
    expect(await readFile(path.join(repo, 'keep.txt'), 'utf8')).toBe('keep\n')
    expect(await fileExists(path.join(repo, 'renamed.txt'))).toBe(false)
    expect(restored).toEqual({ ok: true, keptFilesOfUnknownAge: true })
  })

  // Creating a symlink on Windows needs extra permissions.
  it.skipIf(process.platform === 'win32')(
    'reports no success when Git cannot look at a file that it should restore',
    async () => {
      const repo = await createRepo()
      await mkdir(path.join(repo, 'docs'))
      await writeFile(path.join(repo, 'docs', 'guide.txt'), 'guide\n', 'utf8')
      await git(repo, ['add', '.'])
      await git(repo, ['commit', '-m', 'docs'])
      const { storage } = createSqliteStorage()
      const service = new RewindCheckpointService(storage, silentLogger)
      await service.captureTurnBaseline({
        sessionId: 'sess-1',
        itemId: 'orca:send:m1',
        cwd: repo,
        wslDistro: null
      })
      await rm(path.join(repo, 'docs'), { recursive: true })
      await symlink('docs', path.join(repo, 'docs'))
      await writeFile(path.join(repo, 'tracked.txt'), 'edited\n', 'utf8')

      const restored = await service.restoreForRewind({
        sessionId: 'sess-1',
        itemId: 'orca:send:m1',
        operationId: 'op-1',
        isWorkspaceBusy: notBusy
      })
      expect(restored).toEqual({ ok: false, reason: 'file-restore-failed' })
      expect(await readFile(path.join(repo, 'tracked.txt'), 'utf8')).toBe('edited\n')
    }
  )

  // Windows has no folder modes.
  it.skipIf(process.platform === 'win32').each(['tracked', 'untracked', 'cached untracked'])(
    'never overwrites or moves a user file in a %s folder that Git could not open at capture',
    async (kind) => {
      const repo = await createRepo()
      const folder = path.join(repo, 'docs')
      const file = path.join(folder, 'guide.txt')
      await mkdir(folder)
      if (kind === 'tracked') {
        await writeFile(file, 'guide\n', 'utf8')
        await git(repo, ['add', '.'])
        await git(repo, ['commit', '-m', 'docs'])
      }
      await writeFile(file, 'user text\n', 'utf8')
      const { storage } = createSqliteStorage()
      const service = new RewindCheckpointService(storage, silentLogger)
      await chmod(folder, 0)
      if (kind === 'cached untracked') {
        await git(repo, ['config', 'core.untrackedCache', 'true'])
        // Git caches only folders older than the index.
        const old = new Date('2024-01-01T00:00:00Z')
        await utimes(folder, old, old)
        await utimes(repo, old, old)
        await git(repo, ['status'])
      }
      const indexBefore = await readFile(path.join(repo, '.git', 'index'))
      await service.captureTurnBaseline({
        sessionId: 'sess-1',
        itemId: 'orca:send:m1',
        cwd: repo,
        wslDistro: null
      })
      await chmod(folder, 0o755)
      // Renews the change time, so the file no longer looks older than the checkpoint.
      await chmod(file, 0o600)
      await writeFile(path.join(repo, 'tracked.txt'), 'agent\n', 'utf8')

      const restored = await service.restoreForRewind({
        sessionId: 'sess-1',
        itemId: 'orca:send:m1',
        operationId: 'op-1',
        isWorkspaceBusy: notBusy
      })
      expect(restored).toEqual(
        kind === 'tracked'
          ? { ok: false, reason: 'checkpoint-unavailable' }
          : { ok: true, keptFilesOfUnknownAge: true }
      )
      const indexAfter = await readFile(path.join(repo, '.git', 'index'))
      expect(indexAfter.equals(indexBefore)).toBe(true)
      expect(await readFile(file, 'utf8')).toBe('user text\n')
      expect(await readFile(path.join(repo, 'tracked.txt'), 'utf8')).toBe(
        kind === 'tracked' ? 'agent\n' : 'v1\n'
      )
    }
  )

  // Root and Windows can look into the folder anyway.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'does not move a closed folder away whose parent the agent renamed',
    async () => {
      const repo = await createRepo()
      await mkdir(path.join(repo, 'wrap', 'data'), { recursive: true })
      await writeFile(path.join(repo, 'wrap', 'a.txt'), 'a\n', 'utf8')
      await writeFile(path.join(repo, 'wrap', 'data', 'user.txt'), 'user text\n', 'utf8')
      await chmod(path.join(repo, 'wrap', 'data'), 0)
      const { storage } = createSqliteStorage()
      const service = new RewindCheckpointService(storage, silentLogger)
      await service.captureTurnBaseline({
        sessionId: 'sess-1',
        itemId: 'orca:send:m1',
        cwd: repo,
        wslDistro: null
      })
      await rename(path.join(repo, 'wrap'), path.join(repo, 'wrap2'))

      const restored = await service.restoreForRewind({
        sessionId: 'sess-1',
        itemId: 'orca:send:m1',
        operationId: 'op-1',
        isWorkspaceBusy: notBusy
      })
      await chmod(path.join(repo, 'wrap2', 'data'), 0o755)
      expect(restored).toEqual({ ok: true, keptFilesOfUnknownAge: true })
      expect(await readdir(path.join(repo, 'wrap2'))).toEqual(['data'])
      expect(await readFile(path.join(repo, 'wrap2', 'data', 'user.txt'), 'utf8')).toBe(
        'user text\n'
      )
      expect(await readFile(path.join(repo, 'wrap', 'a.txt'), 'utf8')).toBe('a\n')
    }
  )

  it('keeps a renamed ignored file that equals a checkpoint file only after a clean filter', async () => {
    isolateProcessGitConfig()
    const repo = await createRepo()
    await git(repo, ['config', 'filter.strip.clean', 'sed /^output/d'])
    await mkdir(path.join(repo, 'runs'))
    await writeFile(path.join(repo, 'runs', 'a.ipynb'), 'cell\noutput\n', 'utf8')
    await writeFile(path.join(repo, 'a.ipynb'), 'cell\n', 'utf8')
    await writeFile(path.join(repo, '.gitattributes'), '*.ipynb filter=strip\n', 'utf8')
    await writeFile(path.join(repo, '.gitignore'), 'runs/\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'ignore runs'])
    const { storage } = createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)
    await service.captureTurnBaseline({
      sessionId: 'sess-1',
      itemId: 'orca:send:m1',
      cwd: repo,
      wslDistro: null
    })

    await rename(path.join(repo, 'runs'), path.join(repo, 'old-runs'))

    const restored = await service.restoreForRewind({
      sessionId: 'sess-1',
      itemId: 'orca:send:m1',
      operationId: 'op-1',
      isWorkspaceBusy: notBusy
    })
    expect(restored.ok).toBe(true)
    expect(await readFile(path.join(repo, 'old-runs', 'a.ipynb'), 'utf8')).toBe('cell\noutput\n')
  })

  it.skipIf(process.platform === 'win32')(
    'rewinds past a file in a renamed ignored folder whose WSL name Windows cannot open',
    async () => {
      isolateProcessGitConfig()
      const repo = await createRepo()
      await mkdir(path.join(repo, 'logs'))
      await writeFile(path.join(repo, 'logs', 'app.log'), 'log\n', 'utf8')
      await writeFile(path.join(repo, 'logs', '10:00.log'), 'log\n', 'utf8')
      await writeFile(path.join(repo, '.gitignore'), 'logs/\n', 'utf8')
      await git(repo, ['add', '.'])
      await git(repo, ['commit', '-m', 'ignore logs'])
      const { storage } = createSqliteStorage()
      const service = new RewindCheckpointService(storage, silentLogger)
      await service.captureTurnBaseline({
        sessionId: 'sess-1',
        itemId: 'orca:send:m1',
        cwd: repo,
        wslDistro: 'Ubuntu'
      })

      await rename(path.join(repo, 'logs'), path.join(repo, 'old-logs'))
      await writeFile(path.join(repo, 'tracked.txt'), 'agent\n', 'utf8')

      const restored = await service.restoreForRewind({
        sessionId: 'sess-1',
        itemId: 'orca:send:m1',
        operationId: 'op-1',
        isWorkspaceBusy: notBusy
      })
      expect(restored.ok).toBe(true)
      expect(await readFile(path.join(repo, 'tracked.txt'), 'utf8')).toBe('v1\n')
      expect((await readdir(path.join(repo, 'old-logs'))).toSorted()).toEqual([
        '10:00.log',
        'app.log'
      ])
    }
  )

  it('rewinds past a file in a renamed ignored folder that changes after the rewind starts', async () => {
    isolateProcessGitConfig()
    const repo = await createRepo()
    await mkdir(path.join(repo, 'logs'))
    await writeFile(path.join(repo, 'logs', 'old.log'), 'old\n', 'utf8')
    await writeFile(path.join(repo, 'logs', 'app.log'), 'log\n', 'utf8')
    await writeFile(path.join(repo, '.gitignore'), 'logs/\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'ignore logs'])
    const { storage } = createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)
    await service.captureTurnBaseline({
      sessionId: 'sess-1',
      itemId: 'orca:send:m1',
      cwd: repo,
      wslDistro: null
    })

    await rename(path.join(repo, 'logs'), path.join(repo, 'old-logs'))
    await writeFile(path.join(repo, 'tracked.txt'), 'agent\n', 'utf8')
    const afterRewindStart = new Date(Date.UTC(2100, 0, 1))
    await utimes(path.join(repo, 'old-logs', 'app.log'), afterRewindStart, afterRewindStart)

    const restored = await service.restoreForRewind({
      sessionId: 'sess-1',
      itemId: 'orca:send:m1',
      operationId: 'op-1',
      isWorkspaceBusy: notBusy
    })
    expect(restored.ok).toBe(true)
    expect(await readFile(path.join(repo, 'tracked.txt'), 'utf8')).toBe('v1\n')
    expect((await readdir(path.join(repo, 'old-logs'))).toSorted()).toEqual(['app.log', 'old.log'])
  })

  it('refuses to rewind over a renamed ignored folder that took the place of a tracked file', async () => {
    isolateProcessGitConfig()
    const repo = await createRepo()
    await mkdir(path.join(repo, 'uploads'))
    await writeFile(path.join(repo, 'uploads', 'photo.txt'), 'photo\n', 'utf8')
    await writeFile(path.join(repo, '.gitignore'), 'uploads/\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'ignore uploads'])
    const { storage } = createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)
    await service.captureTurnBaseline({
      sessionId: 'sess-1',
      itemId: 'orca:send:m1',
      cwd: repo,
      wslDistro: null
    })

    await rm(path.join(repo, 'tracked.txt'))
    await rename(path.join(repo, 'uploads'), path.join(repo, 'tracked.txt'))

    const restored = await service.restoreForRewind({
      sessionId: 'sess-1',
      itemId: 'orca:send:m1',
      operationId: 'op-1',
      isWorkspaceBusy: notBusy
    })
    expect(restored.ok).toBe(false)
    expect(await readFile(path.join(repo, 'tracked.txt', 'photo.txt'), 'utf8')).toBe('photo\n')
  })

  it("removes what the agent made when the workspace's file times run behind the host clock", async () => {
    isolateProcessGitConfig()
    const repo = await createRepo()
    const { storage } = createSqliteStorage()
    const hostNow = Date.UTC(2100, 0, 1)
    const service = new RewindCheckpointService(storage, silentLogger, () => hostNow)
    await service.captureTurnBaseline({
      sessionId: 'sess-1',
      itemId: 'orca:send:m1',
      cwd: repo,
      wslDistro: null
    })

    await writeFile(path.join(repo, 'note.md'), 'note\n', 'utf8')
    await rm(path.join(repo, 'tracked.txt'))
    await mkdir(path.join(repo, 'tracked.txt'))
    await writeFile(path.join(repo, 'tracked.txt', 'x.ts'), 'x\n', 'utf8')

    const restored = await service.restoreForRewind({
      sessionId: 'sess-1',
      itemId: 'orca:send:m1',
      operationId: 'op-1',
      isWorkspaceBusy: notBusy
    })
    expect(restored.ok).toBe(true)
    expect(await fileExists(path.join(repo, 'note.md'))).toBe(false)
    expect(await readFile(path.join(repo, 'tracked.txt'), 'utf8')).toBe('v1\n')
  })

  it('preserves user staged index and LF/CRLF line endings under core.autocrlf=true, and cleans refs after worktree deletion', async () => {
    const repo = await createRepo()
    await git(repo, ['config', 'core.autocrlf', 'true'])
    const worktree = path.join(path.dirname(repo), `${path.basename(repo)}-wt`)
    cleanupDirs.push(worktree)
    await git(repo, ['worktree', 'add', '-b', 'feat', worktree])

    const wtIndex = await resolveLocalGitIndexPath(worktree)
    expect(wtIndex).toBeTruthy()
    expect(await fileExists(wtIndex!)).toBe(true)

    const { storage } = createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)

    // Stage v-staged in user index, then write v-worktree (LF) on disk before turn 1
    await writeFile(path.join(worktree, 'tracked.txt'), 'staged-v1\n', 'utf8')
    await git(worktree, ['add', 'tracked.txt'])
    await writeFile(path.join(worktree, 'tracked.txt'), 'worktree-lf\nline2\n', 'utf8')

    await service.captureTurnBaseline({
      sessionId: 'sess-wt',
      itemId: 'orca:send:w1',
      cwd: worktree,
      wslDistro: null
    })

    // Agent edits file during turn 1 and replaces a tracked file with a directory
    await writeFile(path.join(worktree, 'tracked.txt'), 'agent-crlf\r\nchanged\r\n', 'utf8')
    await rm(path.join(worktree, 'keep.txt'))
    await mkdir(path.join(worktree, 'keep.txt'), { recursive: true })
    await writeFile(path.join(worktree, 'keep.txt', 'nested.txt'), 'dir-child\n', 'utf8')

    // Rewind files -> working tree restores LF baseline + file-over-dir byte-for-byte AND user's staged index stays intact
    const restored = await service.restoreForRewind({
      sessionId: 'sess-wt',
      itemId: 'orca:send:w1',
      operationId: 'op-wt',
      isWorkspaceBusy: notBusy
    })
    expect(restored.ok).toBe(true)
    expect(await readFile(path.join(worktree, 'tracked.txt'), 'utf8')).toBe('worktree-lf\nline2\n')
    expect(await readFile(path.join(worktree, 'keep.txt'), 'utf8')).toBe('keep\r\n')
    expect(await git(worktree, ['show', ':tracked.txt'])).toBe('staged-v1')

    // Delete the worktree directory completely, then verify session cleanup still removes the shared-repo ref
    await rm(worktree, { recursive: true, force: true })
    await service.deleteSessionCheckpoints('sess-wt')
    expect(
      await hasGitCheckpointRef({ cwd: repo }, turnCheckpointRef('sess-wt', 'orca:send:w1'))
    ).toBe(false)
  })

  it('puts back a file that Git removed before the rewind failed', async () => {
    const repo = await createRepo()
    await writeFile(path.join(repo, '.gitattributes'), '*.flt filter=broken\n', 'utf8')
    await writeFile(path.join(repo, 'z.flt'), 'v1\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'filtered file'])
    const { storage } = createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)
    await service.captureTurnBaseline({
      sessionId: 'sess-1',
      itemId: 'orca:send:m1',
      cwd: repo,
      wslDistro: null
    })
    await writeFile(path.join(repo, 'tracked.txt'), 'edited\n', 'utf8')
    await writeFile(path.join(repo, 'z.flt'), 'edited\n', 'utf8')
    await git(repo, ['config', 'filter.broken.smudge', 'exit 1'])
    await git(repo, ['config', 'filter.broken.required', 'true'])

    const restored = await service.restoreForRewind({
      sessionId: 'sess-1',
      itemId: 'orca:send:m1',
      operationId: 'op-1',
      isWorkspaceBusy: notBusy
    })
    expect(await readFile(path.join(repo, 'z.flt'), 'utf8').catch(() => 'missing')).toBe('edited\n')
    expect(await readFile(path.join(repo, 'tracked.txt'), 'utf8')).toBe('edited\n')
    expect(restored).toEqual({ ok: false, reason: 'file-restore-failed' })
  })

  it('reports non-git folders cleanly and refuses restore when another chat is busy in the workspace', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'orca-nongit-'))
    cleanupDirs.push(folder)
    const { storage } = createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)

    await service.captureTurnBaseline({
      sessionId: 'sess-ng',
      itemId: 'orca:send:m1',
      cwd: folder,
      wslDistro: null
    })
    expect(
      await service.checkRewindCheckpoint({
        sessionId: 'sess-ng',
        itemId: 'orca:send:m1',
        isWorkspaceBusy: notBusy
      })
    ).toEqual({ canRestoreFiles: false, reason: 'non-git' })

    const repo = await createRepo()
    await service.captureTurnBaseline({
      sessionId: 'sess-busy',
      itemId: 'orca:send:m1',
      cwd: repo,
      wslDistro: null
    })
    await writeFile(path.join(repo, 'tracked.txt'), 'active-edit\n', 'utf8')
    const busy = async () => true
    expect(
      await service.checkRewindCheckpoint({
        sessionId: 'sess-busy',
        itemId: 'orca:send:m1',
        isWorkspaceBusy: busy
      })
    ).toEqual({ canRestoreFiles: false, reason: 'workspace-busy' })
    expect(
      await service.restoreForRewind({
        sessionId: 'sess-busy',
        itemId: 'orca:send:m1',
        operationId: 'op-busy',
        isWorkspaceBusy: busy
      })
    ).toEqual({ ok: false, reason: 'workspace-busy' })
    expect(await readFile(path.join(repo, 'tracked.txt'), 'utf8')).toBe('active-edit\n')
  })

  it('removes kept capture indexes from submodule git dirs on session delete', async () => {
    const source = await createRepo()
    const repo = await createRepo()
    await git(repo, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'lib'])
    await git(repo, ['commit', '-m', 'add submodule'])
    await writeFile(path.join(repo, 'lib', 'tracked.txt'), 'dirty\n', 'utf8')
    const { storage } = createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)

    await service.captureTurnBaseline({
      sessionId: 'sess-sub',
      itemId: 'orca:send:s1',
      cwd: repo,
      wslDistro: null
    })
    const indexRoot = captureIndexStoreRoot(path.join(repo, '.git', 'modules', 'lib'))
    expect(await readdir(indexRoot)).toHaveLength(1)

    await service.deleteSessionCheckpoints('sess-sub')

    expect(await readdir(indexRoot)).toEqual([])
  })

  it('resolves provider_item_id aliases, prunes rewound checkpoints, and sweeps all session refs on delete', async () => {
    const repo = await createRepo()
    const { db, storage } = createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)

    await writeFile(path.join(repo, 'tracked.txt'), 'dirty-1\n', 'utf8')
    await service.captureTurnBaseline({
      sessionId: 'sess-alias',
      itemId: 'orca:send:c1',
      cwd: repo,
      wslDistro: null
    })
    await writeFile(path.join(repo, 'tracked.txt'), 'dirty-2\n', 'utf8')
    await service.captureTurnBaseline({
      sessionId: 'sess-alias',
      itemId: 'orca:send:c2',
      cwd: repo,
      wslDistro: null
    })

    // Seed a leftover ref in the same session scope to prove session deletion sweeps the full prefix
    const leftoverPreRef = `${checkpointScopeRefPrefix('sess-alias')}pre-rewind-crashed`
    const head = await git(repo, ['rev-parse', 'HEAD'])
    await git(repo, ['update-ref', leftoverPreRef, head])

    // Register canonical provider_item_id alias via journal_submission_attempts
    db.prepare('INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES(?,?,?)').run(
      'sess-alias',
      'ws-1',
      'epoch-1'
    )
    const insertAttempt = db.prepare(
      `INSERT INTO journal_submission_attempts
        (session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id, ordinal,
         submitted_at, fingerprint, dispatch_state, payload_json)
       VALUES (?, ?, ?, ?, 0, 1, ?, ?, ?, ?, 'accepted', ?)`
    )
    insertAttempt.run(
      'sess-alias',
      'epoch-1',
      'c1',
      1,
      'orca:send:c1',
      1,
      1,
      'fp-1',
      JSON.stringify({ providerItemId: 'provider-msg-1' })
    )
    insertAttempt.run(
      'sess-alias',
      'epoch-1',
      'c2',
      2,
      'orca:send:c2',
      2,
      2,
      'fp-2',
      JSON.stringify({ providerItemId: 'provider-msg-2' })
    )

    expect(
      await service.checkRewindCheckpoint({
        sessionId: 'sess-alias',
        itemId: 'provider-msg-1',
        isWorkspaceBusy: notBusy
      })
    ).toEqual({ canRestoreFiles: true })

    // Prune c2 via its canonical provider item id
    await service.pruneAfterRewind('sess-alias', ['provider-msg-2'])
    expect(
      await hasGitCheckpointRef({ cwd: repo }, turnCheckpointRef('sess-alias', 'orca:send:c2'))
    ).toBe(false)
    expect(
      await hasGitCheckpointRef({ cwd: repo }, turnCheckpointRef('sess-alias', 'orca:send:c1'))
    ).toBe(true)

    // Delete session -> removes remaining refs, leftover pre-rewind ref, SQLite rows, and kept capture index
    const indexRoot = captureIndexStoreRoot(path.join(repo, '.git'))
    expect((await readdir(indexRoot)).length).toBeGreaterThan(0)
    await service.deleteSessionCheckpoints('sess-alias')
    expect(
      await hasGitCheckpointRef({ cwd: repo }, turnCheckpointRef('sess-alias', 'orca:send:c1'))
    ).toBe(false)
    expect(await hasGitCheckpointRef({ cwd: repo }, leftoverPreRef)).toBe(false)
    expect(
      readRewindCheckpointStorage(db, { kind: 'list-session', sessionId: 'sess-alias' })
    ).toEqual([])
    expect(await readdir(indexRoot)).toEqual([])
    expect(
      applyRewindCheckpointStorage(db, { kind: 'delete-session', sessionId: 'sess-alias' })
    ).toEqual([])
    expect(checkpointScopeRefPrefix('sess-alias')).toContain('refs/orca/checkpoints/')
  })
})
