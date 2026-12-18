import { execFile } from 'node:child_process'
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { resolveAgentSessionLaunchDirectory } from '../../runtime/agent-session/launch/agent-session-launch-directory'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import { createRestTestRig } from '../agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import { claudeAndCodexDeclared } from '../agent-session-wire/providers/testing/structured-agent-session-adapter-router.test-fixture'
import { createStructuredAgentSessionRewindCheckpoints } from './rewind-checkpoint-host'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../agent-session-journal/journal-domain-schema'
import { readJournalSqlDatabase } from '../agent-session-journal/journal-sql-database-read'
import { applyJournalWriterEffect } from '../agent-session-journal/journal-writer-effects'
import { hasGitCheckpointRef } from './git-checkpoint-restore'
import { hasStableFolderIdentity } from './git-checkpoint-directory'
import {
  RewindCheckpointService,
  checkpointScopeRefPrefix,
  turnCheckpointRef
} from './rewind-checkpoint-service'
import {
  applyRewindCheckpointStorage,
  readRewindCheckpointStorage
} from './rewind-checkpoint-sqlite'
import type { RewindCheckpointStorage } from './rewind-checkpoint-schema'
import { captureIndexStoreRoot } from './git-checkpoint-capture-index'
import { resolveLocalGitIndexPath } from './git-checkpoint-repo-probe'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'

installRealWorkerThreadChildProcesses()

const execFileAsync = promisify(execFile)

const cleanupDirs: string[] = []
const cleanupDbs: Database.Database[] = []

afterEach(async () => {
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

async function createRepo(parent = tmpdir()): Promise<string> {
  const dir = await mkdtemp(path.join(parent, 'orca-rewind-test-'))
  cleanupDirs.push(dir)
  await git(dir, ['init', '-b', 'main'])
  await writeFile(path.join(dir, 'tracked.txt'), 'v1\n', 'utf8')
  await writeFile(path.join(dir, 'keep.txt'), 'keep\n', 'utf8')
  await git(dir, ['add', '.'])
  await git(dir, ['commit', '-m', 'initial'])
  return dir
}

function createSqliteStorage(): { db: Database.Database; storage: RewindCheckpointStorage } {
  const db = new Database(':memory:')
  cleanupDbs.push(db)
  migrateJournalDomainSchema(db)
  const storage: RewindCheckpointStorage = {
    get readOnly() {
      return false
    },
    get isClosed() {
      return false
    },
    read: async (operation) => {
      const result = readJournalSqlDatabase(db, { kind: 'rewind-checkpoints', operation })
      if (result.kind !== 'rewind-checkpoints') {
        throw new Error(`unexpected read result ${result.kind}`)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readJournalSqlDatabase returns the value for this exact operation kind.
      return result.value as never
    },
    write: async (operation) => {
      const result = applyJournalWriterEffect(db, '', { kind: 'rewind-checkpoints', operation })
      if (!result || typeof result !== 'object' || !('rewindCheckpoints' in result)) {
        throw new Error('missing rewind-checkpoints effect result')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: applyJournalWriterEffect returns the value for this exact operation kind.
      return result.rewindCheckpoints as never
    }
  }
  return { db, storage }
}

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {}
}

const notBusy = async () => false

async function fileExists(target: string): Promise<boolean> {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

describe('RewindCheckpointService', () => {
  it.each(['api', 'link', 'root', '.git'])('blocks rewind after replacing %s', async (change) => {
    const repo = await realpath(await createRepo())
    const cwd = path.join(repo, 'api')
    const sibling = path.join(repo, 'web')
    await mkdir(cwd)
    await mkdir(sibling)
    await writeFile(path.join(cwd, 'file'), 'api')
    const file = path.join(sibling, 'file')
    await writeFile(file, 'web')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'add both folders'])
    const { db, storage } = createSqliteStorage()
    const input = { sessionId: 'chat', itemId: 'turn', isWorkspaceBusy: notBusy }
    const service = new RewindCheckpointService(storage, silentLogger)
    await service.captureTurnBaseline({ ...input, cwd, workspaceRoot: repo, wslDistro: null })
    if (!(await hasStableFolderIdentity(await stat(cwd, { bigint: true })))) {
      expect(await service.checkRewindCheckpoint(input)).toEqual({
        canRestoreFiles: false,
        reason: 'capture-failed'
      })
      return
    }
    expect(await service.preflightRestoreForRewind(input)).toBeNull()
    // Older readers offer file restore for every 'ready' row, ignoring the ref suffix.
    expect(
      db.prepare("SELECT 1 FROM journal_rewind_checkpoints WHERE status='ready'").get()
    ).toBeUndefined()

    if (change === 'link') {
      await rename(cwd, path.join(repo, 'moved'))
      await symlink(sibling, cwd, 'junction')
    } else {
      const dir = change === 'root' ? repo : path.join(repo, change)
      const old = `${repo}-old`
      await rename(dir, old)
      cleanupDirs.push(old)
      await mkdir(dir)
      for (const name of await readdir(old)) {
        await rename(path.join(old, name), path.join(dir, name))
      }
    }
    const edited = change === 'link' ? file : path.join(cwd, 'file')
    await writeFile(edited, 'unsaved edits')
    const restarted = new RewindCheckpointService(storage, silentLogger)
    expect(await restarted.preflightRestoreForRewind(input)).toBe('checkpoint-unavailable')
    const result = await restarted.restoreForRewind({ ...input, operationId: 'attempt' })
    expect(await readFile(edited, 'utf8')).toBe('unsaved edits')
    expect(result).toEqual({ ok: false, reason: 'checkpoint-unavailable' })
  })

  it('rewinds unindexed nested checkouts without touching submodules added later', async () => {
    const cwd = await realpath(await createRepo())
    if (!(await hasStableFolderIdentity(await stat(cwd, { bigint: true })))) {
      return
    }
    const origin = await createRepo()
    const child = await createRepo()
    const modules = ['-c', 'protocol.file.allow=always', 'submodule']
    await git(origin, [...modules, 'add', child, 'nested'])
    await git(origin, ['commit', '-m', 'nested'])
    await git(cwd, [...modules, 'add', origin, 'lib'])
    await git(cwd, [...modules, 'add', child, 'empty'])
    await git(cwd, ['commit', '-m', 'submodules'])
    await git(cwd, ['submodule', 'deinit', '-f', 'empty'])
    await git(cwd, [...modules, 'update', '--init', '--recursive', 'lib'])
    await git(cwd, ['rm', '--cached', 'lib'])
    await rm(path.join(cwd, '.gitmodules'))
    const service = new RewindCheckpointService(createSqliteStorage().storage, silentLogger)
    const input = { sessionId: 'scoped', itemId: 'turn', isWorkspaceBusy: notBusy }
    await service.captureTurnBaseline({ ...input, cwd, bindDirectory: true, wslDistro: null })
    const lib = path.join(cwd, 'lib')
    const file = path.join(lib, 'nested', 'tracked.txt')
    await git(lib, ['rm', '--cached', 'nested'])
    await git(cwd, ['restore', '--', '.gitmodules'])
    await git(cwd, [...modules, 'add', child, 'later'])
    const later = path.join(cwd, 'later', 'tracked.txt')
    await writeFile(later, 'keep edits')
    await writeFile(file, 'after')
    expect(await service.restoreForRewind({ ...input, operationId: 'rewind' })).toEqual({
      ok: true
    })
    expect(await readFile(file, 'utf8')).toBe('v1\n')
    expect(await readFile(later, 'utf8')).toBe('keep edits')
    expect(await git(cwd, ['ls-files', 'lib'])).toBe('')
    expect(await git(lib, ['ls-files', 'nested'])).toBe('')
  })

  it('protects a replacement submodule worktree sharing the same checkpoint refs', async () => {
    const cwd = await realpath(await createRepo())
    const source = await createRepo()
    const sub = path.join(cwd, 'sub')
    await git(cwd, ['-c', 'protocol.file.allow=always', 'submodule', 'add', source, 'sub'])
    await git(cwd, ['commit', '-m', 'add submodule'])
    const { storage } = createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)
    const input = { sessionId: 'scoped', itemId: 'turn', isWorkspaceBusy: notBusy }
    await service.captureTurnBaseline({ ...input, cwd, bindDirectory: true, wslDistro: null })
    if (!(await hasStableFolderIdentity(await stat(cwd, { bigint: true })))) {
      expect(await service.checkRewindCheckpoint(input)).toMatchObject({ reason: 'capture-failed' })
      return
    }
    // A staged removal leaves the saved gitlink and its checkout intact.
    await git(cwd, ['rm', '--cached', 'sub'])
    expect(await service.preflightRestoreForRewind(input)).toBeNull()
    const other = path.join(source, 'other')
    await git(sub, ['worktree', 'add', '--detach', other])
    await rename(sub, path.join(source, 'original'))
    await git(other, ['worktree', 'move', other, sub])
    const file = path.join(sub, 'tracked.txt')
    await writeFile(file, 'new checkout edits')
    const result = await service.restoreForRewind({ ...input, operationId: 'attempt' })
    expect(await readFile(file, 'utf8')).toBe('new checkout edits')
    expect(result).toEqual({ ok: false, reason: 'checkpoint-unavailable' })
  })

  it('keeps a pinned writer visible to rewind across cold scans and workspace changes', async () => {
    const workspace = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-multi-')))
    onTestFinished(() => rm(workspace, { recursive: true, force: true }))
    const repo = await realpath(await createRepo(workspace))
    const pin = path.join(repo, 'api')
    await mkdir(pin)
    const scopedPreflight = (await hasStableFolderIdentity(await stat(pin, { bigint: true })))
      ? null
      : 'checkpoint-unavailable'
    const writer = agentSessionRecordFixture({
      sessionId: 'writer',
      location: { workspaceId: 'other', workspaceKind: 'git-worktree' },
      launchDirectory: pin
    })
    const target = agentSessionRecordFixture({ sessionId: 'target' })
    let online = true
    let writerRoot = repo
    const rig = await createRestTestRig({
      agents: claudeAndCodexDeclared(),
      resolveWorkspacePath: async (id) => {
        if (id === 'other' && !online) {
          throw new Error('selector_not_found')
        }
        return id === 'other' ? writerRoot : repo
      }
    })
    onTestFinished(() => rig.dispose())
    vi.spyOn(rig.store, 'getRecord').mockImplementation((id) => (id === 'writer' ? writer : target))
    const checkpoints = createStructuredAgentSessionRewindCheckpoints(() => ({
      deps: rig.host.deps,
      sessions: new Map(),
      runtimeState: {
        hasDeliveryWork: () => false,
        startFlights: { has: (id) => id === 'writer', startingSessionIds: () => ['writer'] }
      },
      clientDelivery: { childWorkOpen: () => false },
      now: Date.now
    }))
    const item = agentJournalSubmissionKey('turn')
    await checkpoints.captureTurnBaseline('target', 'turn')
    await checkpoints.captureTurnBaseline('writer', 'turn')
    online = false
    const file = path.join(repo, 'tracked.txt')
    await writeFile(file, 'in progress')
    expect(await checkpoints.preflightRestoreForRewind('writer', item)).toBe(scopedPreflight)
    expect(await checkpoints.preflightRestoreForRewind('target', item)).toBe('workspace-busy')
    expect(await checkpoints.restoreForRewind('target', item, 'op')).toEqual({
      ok: false,
      reason: 'workspace-busy'
    })
    expect(await readFile(file, 'utf8')).toBe('in progress')

    // After restart the provider is starting and hasn't reported the shared root yet.
    const sibling = await realpath(await createRepo(workspace))
    writer.launchDirectory = sibling
    expect(await checkpoints.preflightRestoreForRewind('target', item)).toBe('workspace-busy')
    online = true
    await checkpoints.captureTurnBaseline('writer', 'outside')
    expect(
      await checkpoints.checkRewindCheckpoint('writer', agentJournalSubmissionKey('outside'))
    ).toMatchObject({ reason: 'no-checkpoint' })

    const separate = await realpath(await createRepo())
    const alias = path.join(separate, 'legacy')
    await symlink(pin, alias, 'junction')
    writer.launchDirectory = alias
    await checkpoints.captureTurnBaseline('writer', 'unremembered')
    expect(
      await checkpoints.preflightRestoreForRewind(
        'writer',
        agentJournalSubmissionKey('unremembered')
      )
    ).toBe(scopedPreflight)
    online = false
    const launch = (root: string) =>
      resolveAgentSessionLaunchDirectory(
        { store: rig.store, resolveWorkspacePath: async () => root },
        writer,
        checkpoints.rememberLaunchDirectory
      )
    await launch(repo)
    await checkpoints.captureTurnBaseline('writer', 'legacy')
    expect(
      await checkpoints.preflightRestoreForRewind('writer', agentJournalSubmissionKey('legacy'))
    ).toBe(scopedPreflight)
    await rm(pin, { recursive: true })
    await symlink(separate, pin, 'junction')
    await checkpoints.captureTurnBaseline('writer', 'redirected')
    expect(
      await checkpoints.checkRewindCheckpoint('writer', agentJournalSubmissionKey('redirected'))
    ).toMatchObject({ reason: 'no-checkpoint' })
    expect(await checkpoints.preflightRestoreForRewind('target', item)).toBe('workspace-busy')
    writer.launchDirectory = separate
    await launch(separate)
    expect(await checkpoints.preflightRestoreForRewind('target', item)).toBeNull()

    // A starting folder inside one member doesn't restrict writes to its sibling.
    writer.launchDirectory = sibling
    await launch(workspace)
    await checkpoints.captureTurnBaseline('writer', 'scoped')
    expect(
      await checkpoints.preflightRestoreForRewind('writer', agentJournalSubmissionKey('scoped'))
    ).toBe(scopedPreflight)
    expect(await checkpoints.preflightRestoreForRewind('target', item)).toBe('workspace-busy')

    // Widen a folder registration while the same provider is still running.
    online = true
    writer.location.workspaceKind = 'folder'
    writerRoot = sibling
    await launch(sibling)
    expect(await checkpoints.preflightRestoreForRewind('target', item)).toBeNull()
    writerRoot = workspace
    expect(await checkpoints.preflightRestoreForRewind('target', item)).toBe('workspace-busy')
    expect(await checkpoints.restoreForRewind('target', item, 'widened')).toEqual({
      ok: false,
      reason: 'workspace-busy'
    })
    expect(await readFile(file, 'utf8')).toBe('in progress')
  })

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

  it('keeps non-git cleanup debt without retrying Git and still drains real debt queued behind it', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'orca-nongit-debt-'))
    cleanupDirs.push(folder)
    const repo = await createRepo()
    const { storage } = createSqliteStorage()
    const warnings: string[] = []
    let now = 1_000
    const service = new RewindCheckpointService(
      storage,
      { ...silentLogger, warn: (message) => warnings.push(message) },
      () => now
    )
    const seed = (
      sessionId: string,
      itemId: string,
      cwd: string,
      status: 'deleting' | 'error' | 'missing',
      capturedAt: number
    ) =>
      storage.write({
        kind: 'upsert',
        row: {
          sessionId,
          itemId,
          checkpointRef: turnCheckpointRef(sessionId, itemId),
          cwd,
          wslDistro: null,
          gitCommonDir: null,
          status,
          capturedAt
        }
      })
    // Older non-git debt fills the whole 64-row drain page ahead of the real debt, with one row beyond it.
    for (let index = 0; index < 65; index++) {
      await seed('sess-ng', `orca:send:d${index}`, folder, 'deleting', index)
    }
    await seed('sess-ng', 'orca:send:e1', folder, 'error', 65)
    await seed('sess-ng', 'orca:send:m1', folder, 'missing', 66)
    const realRef = turnCheckpointRef('sess-real', 'orca:send:r1')
    await git(repo, ['update-ref', realRef, 'HEAD'])
    await seed('sess-real', 'orca:send:r1', repo, 'deleting', 100)
    // Sorted by item: requeued rows share a timestamp, so the query's order among them is arbitrary.
    const listSession = async (sessionId: string) =>
      (await storage.read({ kind: 'list-session', sessionId })).sort((a, b) =>
        a.itemId.localeCompare(b.itemId)
      )

    // One pass reads one page: those 64 rows move behind newer debt without running Git.
    await service.drainDeletingCheckpoints()
    const afterFirstPass = await listSession('sess-ng')
    expect(warnings).toEqual([])
    expect(afterFirstPass.filter((row) => row.capturedAt === now)).toHaveLength(64)
    expect(await hasGitCheckpointRef({ cwd: repo }, realRef)).toBe(true)

    // The next pass gets past them to the real debt.
    await service.drainDeletingCheckpoints()
    expect(await hasGitCheckpointRef({ cwd: repo }, realRef)).toBe(false)
    expect(await listSession('sess-real')).toEqual([])

    // While the chat backs off, later passes neither run Git nor rewrite its rows.
    now += 30_000
    await service.drainDeletingCheckpoints()
    await service.drainDeletingCheckpoints()
    expect(await listSession('sess-ng')).toEqual(afterFirstPass)

    // After the backoff, rows that may own a ref stay as `deleting` debt; the ref-less `missing` row goes.
    now += 30_000
    await service.deleteSessionCheckpoints('sess-ng')
    expect(await listSession('sess-ng')).toEqual(
      afterFirstPass
        .filter((row) => row.status !== 'missing')
        .map((row) => ({ ...row, status: 'deleting', capturedAt: now }))
    )
    expect(warnings).toEqual([])

    // Once the folder is a repository, the drain alone finishes the cleanup.
    await git(folder, ['init', '-b', 'main'])
    now += 60_000
    await service.drainDeletingCheckpoints()
    await service.drainDeletingCheckpoints()
    expect(await listSession('sess-ng')).toEqual([])
    expect(warnings).toEqual([])
  })

  it('skips other chats in a folder with no repo while that folder backs off', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'orca-nongit-shared-'))
    cleanupDirs.push(folder)
    const { storage } = createSqliteStorage()
    const calls: string[] = []
    const counted: RewindCheckpointStorage = {
      get readOnly() {
        return storage.readOnly
      },
      get isClosed() {
        return storage.isClosed
      },
      read: (operation, signal) => {
        calls.push(operation.kind)
        return storage.read(operation, signal)
      },
      write: (operation) => {
        calls.push(operation.kind)
        return storage.write(operation)
      }
    }
    let now = 1_000
    const service = new RewindCheckpointService(counted, silentLogger, () => now)
    let capturedAt = 0
    const seed = (sessionId: string, count: number) =>
      Promise.all(
        Array.from({ length: count }, (_, index) =>
          storage.write({
            kind: 'upsert',
            row: {
              sessionId,
              itemId: `orca:send:${index}`,
              checkpointRef: turnCheckpointRef(sessionId, `orca:send:${index}`),
              cwd: folder,
              wslDistro: null,
              gitCommonDir: null,
              status: 'deleting',
              capturedAt: capturedAt++
            }
          })
        )
      )
    await seed('sess-a', 50)
    await seed('sess-b', 14)
    await seed('sess-c', 1)
    const listSession = (sessionId: string) => storage.read({ kind: 'list-session', sessionId })

    // The first page holds only the first two chats; one probe backs off the whole folder.
    await service.drainDeletingCheckpoints()
    const [rowC] = await listSession('sess-c')
    expect(rowC).toMatchObject({ status: 'deleting', capturedAt: 64 })

    // The next page reaches the third chat, which skips the lock, revalidation and write.
    now += 30_000
    calls.length = 0
    await service.drainDeletingCheckpoints()
    expect(calls).toEqual(['list-deleting'])
    expect(await listSession('sess-c')).toEqual([rowC])
  })

  it('uses one write for mixed rows in a backed-off real repository', async () => {
    const repo = await createRepo()
    const { storage } = createSqliteStorage()
    const writes: string[] = []
    const counted: RewindCheckpointStorage = {
      get readOnly() {
        return storage.readOnly
      },
      get isClosed() {
        return storage.isClosed
      },
      read: (operation, signal) => storage.read(operation, signal),
      write: (operation) => {
        writes.push(operation.kind)
        return storage.write(operation)
      }
    }
    const warnings: string[] = []
    let now = 1_000
    const service = new RewindCheckpointService(
      counted,
      { ...silentLogger, warn: (message) => warnings.push(message) },
      () => now
    )
    const seed = (
      sessionId: string,
      itemId: string,
      checkpointRef: string,
      status: 'deleting' | 'missing' | 'ready',
      capturedAt: number
    ) =>
      storage.write({
        kind: 'upsert',
        row: {
          sessionId,
          itemId,
          checkpointRef,
          cwd: repo,
          wslDistro: null,
          gitCommonDir: null,
          status,
          capturedAt
        }
      })

    // Trigger an ordinary Git failure so the real repository enters workspace backoff.
    await seed('sess-fail', 'orca:send:f1', 'refs/orca/checkpoints/invalid..ref', 'deleting', 1)
    await service.drainDeletingCheckpoints()
    expect(warnings).toHaveLength(1)

    const realRef = turnCheckpointRef('sess-mixed', 'orca:send:r1')
    await git(repo, ['update-ref', realRef, 'HEAD'])
    await seed(
      'sess-mixed',
      'orca:send:m1',
      turnCheckpointRef('sess-mixed', 'orca:send:m1'),
      'missing',
      2
    )
    await seed('sess-mixed', 'orca:send:r1', realRef, 'ready', 3)

    now += 1_000
    writes.length = 0
    await service.deleteSessionCheckpoints('sess-mixed')
    expect(writes).toEqual(['mark-deleting'])
    expect(warnings).toHaveLength(1)
    const rows = (await storage.read({ kind: 'list-session', sessionId: 'sess-mixed' })).sort(
      (a, b) => a.itemId.localeCompare(b.itemId)
    )
    expect(rows.map(({ itemId, status, capturedAt }) => ({ itemId, status, capturedAt }))).toEqual([
      { itemId: 'orca:send:m1', status: 'deleting', capturedAt: now },
      { itemId: 'orca:send:r1', status: 'deleting', capturedAt: now }
    ])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'still tries Git when repository discovery hits a permission error',
    async () => {
      const parent = await mkdtemp(path.join(tmpdir(), 'orca-unreadable-'))
      cleanupDirs.push(parent)
      const folder = path.join(parent, 'locked')
      await mkdir(folder)
      const { db, storage } = createSqliteStorage()
      const warnings: string[] = []
      const service = new RewindCheckpointService(storage, {
        ...silentLogger,
        warn: (message) => warnings.push(message)
      })
      await storage.write({
        kind: 'upsert',
        row: {
          sessionId: 'sess-locked',
          itemId: 'orca:send:l1',
          checkpointRef: turnCheckpointRef('sess-locked', 'orca:send:l1'),
          cwd: folder,
          wslDistro: null,
          gitCommonDir: null,
          status: 'deleting',
          capturedAt: 1
        }
      })

      // Searchable parent keeps `folder` statable while `folder/.git` fails with EACCES.
      await chmod(folder, 0o600)
      try {
        await service.drainDeletingCheckpoints()
      } finally {
        await chmod(folder, 0o700)
      }

      expect(warnings).toHaveLength(1)
      expect(
        readRewindCheckpointStorage(db, { kind: 'list-session', sessionId: 'sess-locked' })
      ).toHaveLength(1)
    }
  )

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
