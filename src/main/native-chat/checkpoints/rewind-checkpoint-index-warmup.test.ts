import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import { GitCommandTimeoutError } from '../../../shared/git/commands/git-command-timeout'
import { isGitWorktreeMutationInFlight } from '../../git/command-runner/git-worktree-mutation-state'
import Database from '../../sqlite/sync-database'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { migrateJournalDomainSchema } from '../agent-session-journal/database/journal-domain-schema'
import { readJournalSqlDatabase } from '../agent-session-journal/chat-reads/journal-sql-database-read'
import { applyJournalWriterEffect } from '../agent-session-journal/journal-writer-effects'
import { checkpointScopeRefPrefix, CheckpointTimeoutTracker } from './rewind-checkpoint-budget'
import { RewindCheckpointIndexWarmer } from './rewind-checkpoint-index-warmup'
import type { RewindCheckpointStorage } from './rewind-checkpoint-schema'
import { RewindCheckpointService } from './rewind-checkpoint-service'

installRealWorkerThreadChildProcesses()

const execFileAsync = promisify(execFile)
const logger = { info: () => {}, warn: () => {}, error: () => {} }
const cleanups: (() => unknown)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

async function git(cwd: string, args: string[]): Promise<string> {
  return (await execFileAsync('git', args, { cwd })).stdout.trim()
}

function createStorage(): RewindCheckpointStorage {
  const db = new Database(':memory:')
  cleanups.push(() => db.close())
  migrateJournalDomainSchema(db)
  return {
    readOnly: false,
    isClosed: false,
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
}

async function setUp(options: { commits?: boolean } = {}) {
  const repo = await mkdtemp(path.join(tmpdir(), 'orca-rewind-warmup-'))
  cleanups.push(() => rm(repo, { recursive: true, force: true, maxRetries: 5 }))
  await git(repo, ['init', '-b', 'main'])
  await git(repo, ['config', 'user.name', 'Test'])
  await git(repo, ['config', 'user.email', 'test@example.com'])
  // While `.git/hold` exists, hashing a .slow file does not end, like gigabytes of new files on a slow disk.
  await git(repo, [
    'config',
    'filter.slow.clean',
    'echo %f >> .git/hashed; while [ -e .git/hold ]; do sleep 0.1; done; cat'
  ])
  await writeFile(path.join(repo, '.gitattributes'), '*.slow filter=slow\n')
  if (options.commits !== false) {
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'initial'])
  }
  await writeFile(path.join(repo, 'big.slow'), 'large\n')
  // Git hashes a file again when it changed in the same second as the index was written.
  await utimes(path.join(repo, 'big.slow'), 1_700_000_000, 1_700_000_000)
  await writeFile(path.join(repo, 'notes.txt'), 'before\n')

  // Budgets end when a test says so, which keeps the tests independent of machine speed.
  let expireBudget = () => {}
  const service = new RewindCheckpointService(createStorage(), logger, undefined, () => {
    const budget = new AbortController()
    expireBudget = () => budget.abort(new GitCommandTimeoutError(5_000))
    return { signal: budget.signal, timedOut: () => budget.signal.aborted, cleanup: () => {} }
  })
  const indexes = path.join(repo, '.git', 'orca-checkpoint-indexes')
  const hashed = async () =>
    (await readFile(path.join(repo, '.git', 'hashed'), 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
  const capture = (itemId: string, sessionId = 'chat') =>
    service.captureTurnBaseline({ sessionId, itemId, cwd: repo, wslDistro: null })
  const hashedMoreThan = (count: number) =>
    vi.waitFor(async () => expect((await hashed()).length).toBeGreaterThan(count), {
      timeout: 20_000
    })
  return {
    repo,
    service,
    indexes,
    capture,
    hashed,
    hashedMoreThan,
    hold: () => writeFile(path.join(repo, '.git', 'hold'), ''),
    release: () => rm(path.join(repo, '.git', 'hold')),
    expireBudget: () => expireBudget(),
    /** Needs `hold`; resolves once the background pass is hashing too. */
    captureUntilTimeout: async (itemId: string, sessionId = 'chat') => {
      const before = (await hashed()).length
      const capturing = capture(itemId, sessionId)
      await hashedMoreThan(before)
      expireBudget()
      await capturing
      await hashedMoreThan(before + 1)
    },
    keptIndex: (count = 1) =>
      vi.waitFor(
        async () => {
          const [kept, ...others] = await readdir(indexes)
          expect(others).toHaveLength(count - 1)
          const meta: { scope: string; tree: string } = JSON.parse(
            await readFile(path.join(indexes, kept!, 'meta.json'), 'utf8')
          )
          const files = await git(repo, ['ls-tree', '--name-only', meta.tree])
          const entries = [
            ...(await readdir(path.join(repo, '.git'))),
            ...(await readdir(path.join(repo, '.git', 'objects')))
          ]
          expect(
            entries.filter((entry) => /^(?:orca-checkpoint-index-|tmp_objdir-)/.test(entry))
          ).toEqual([])
          return { scope: meta.scope, files: files.split('\n') }
        },
        { timeout: 20_000 }
      ),
    canRestore: async (itemId: string, sessionId = 'chat') =>
      (
        await service.checkRewindCheckpoint({
          sessionId,
          itemId,
          isWorkspaceBusy: async () => false
        })
      ).canRestoreFiles
  }
}

it('recovers file rewind each time new files made a capture run out of time', async () => {
  const t = await setUp()

  await t.hold()
  await t.captureUntilTimeout('turn-1')
  // A second timeout in a row also starts the pause that skips further captures.
  const hashedBeforeTurn2 = (await t.hashed()).length
  const turn2 = t.capture('turn-2')
  await t.hashedMoreThan(hashedBeforeTurn2)
  t.expireBudget()
  await turn2
  expect(await t.canRestore('turn-2')).toBe(false)
  await t.release()
  expect((await t.keptIndex()).files).toContain('big.slow')
  expect(await git(t.repo, ['for-each-ref', 'refs/orca/checkpoints'])).toBe('')

  await t.hold()
  await writeFile(path.join(t.repo, 'more.slow'), 'more\n')
  const hashedBefore = (await t.hashed()).length
  await t.captureUntilTimeout('turn-3')
  expect(await t.canRestore('turn-3')).toBe(false)
  await t.release()
  await vi.waitFor(async () => expect((await t.keptIndex()).files).toContain('more.slow'), {
    timeout: 20_000
  })
  expect((await t.hashed()).slice(hashedBefore)).not.toContain('big.slow')

  await t.capture('turn-4')
  expect(await t.canRestore('turn-4')).toBe(true)
  await writeFile(path.join(t.repo, 'notes.txt'), 'after\n')
  await rm(path.join(t.repo, 'big.slow'))
  expect(
    await t.service.restoreForRewind({
      sessionId: 'chat',
      itemId: 'turn-4',
      operationId: 'rewind',
      isWorkspaceBusy: async () => false
    })
  ).toEqual({ ok: true })
  expect(await readFile(path.join(t.repo, 'notes.txt'), 'utf8')).toBe('before\n')
  expect(await readFile(path.join(t.repo, 'big.slow'), 'utf8')).toBe('large\n')
})

it('recovers file rewind in a repository without commits', async () => {
  const t = await setUp({ commits: false })
  await t.hold()
  await t.captureUntilTimeout('turn-1')
  await t.release()
  expect((await t.keptIndex()).files).toContain('big.slow')

  const hashedBefore = (await t.hashed()).length
  await t.capture('turn-2')
  expect(await t.canRestore('turn-2')).toBe(true)
  expect((await t.hashed()).slice(hashedBefore)).not.toContain('big.slow')
})

it('does not reuse an index from other Git settings in a repository without commits', async () => {
  const t = await setUp({ commits: false })
  await t.hold()
  await t.captureUntilTimeout('turn-1')
  await t.release()
  await t.keptIndex()

  await git(t.repo, ['config', 'filter.slow.clean', 'tr a-z A-Z'])
  await t.capture('turn-2')
  const ref = await git(t.repo, ['for-each-ref', '--format=%(refname)', 'refs/orca/checkpoints'])
  expect(await git(t.repo, ['show', `${ref}:big.slow`])).toBe('LARGE')
})

it('keeps the finished hashing when a file vanishes during the background pass', async () => {
  const t = await setUp()
  const vanishing = path.join(t.repo, 'vanishing.txt')
  await writeFile(vanishing, 'temporary\n')
  await t.hold()
  await t.captureUntilTimeout('turn-1')
  await rm(vanishing)
  await t.release()
  expect((await t.keptIndex()).files).toContain('big.slow')

  await t.capture('turn-2')
  expect(await t.canRestore('turn-2')).toBe(true)
})

it('recovers file rewind for every chat of a workspace', async () => {
  const t = await setUp()
  const chats = ['chat-a', 'chat-b', 'chat-c']
  for (const [index, chat] of chats.entries()) {
    await t.hold()
    await t.captureUntilTimeout('turn-1', chat)
    await t.release()
    await t.keptIndex(index + 1)
  }
  for (const chat of chats) {
    await t.capture('turn-2', chat)
    expect(await t.canRestore('turn-2', chat)).toBe(true)
  }
})

it('stops hashing for a chat that is deleted during a slow capture', async () => {
  const t = await setUp()
  await t.hold()
  const capturing = t.capture('turn-1')
  await t.hashedMoreThan(0)
  const deleting = t.service.deleteSessionCheckpoints('chat')
  t.expireBudget()
  await Promise.all([capturing, deleting])
  expect(await readdir(t.indexes).catch(() => [])).toEqual([])

  // Only one pass runs at a time, so one left over from the deleted chat would keep this one from starting.
  await t.captureUntilTimeout('turn-1', 'other-chat')
  await t.release()
  expect((await t.keptIndex()).scope).toBe(checkpointScopeRefPrefix('other-chat'))
  expect(await readdir(t.indexes)).toHaveLength(1)
})

it('stops hashing a workspace over and over when no capture ever succeeds', async () => {
  const { repo, hashed } = await setUp()
  const warmer = new RewindCheckpointIndexWarmer(new CheckpointTimeoutTracker(), logger)
  const ranAfterChange = async (content: string, sessionId = 'chat') => {
    await writeFile(path.join(repo, 'big.slow'), content)
    const before = (await hashed()).length
    await warmer.start({
      sessionId,
      cwd: repo,
      wslDistro: null,
      checkpointRef: `${checkpointScopeRefPrefix(sessionId)}turn`,
      lockKey: 'repo'
    })
    return (await hashed()).length > before
  }
  expect(await ranAfterChange('1')).toBe(true)
  expect(await ranAfterChange('22')).toBe(true)
  expect(await ranAfterChange('333')).toBe(false)
  expect(await ranAfterChange('4444', 'other-chat')).toBe(false)
})

it('bounds the copies of a rewritten large file, also when captures succeed in between', async () => {
  const { repo, hashed } = await setUp()
  const size = 200_000
  const warmer = new RewindCheckpointIndexWarmer(new CheckpointTimeoutTracker(), logger, 2.5 * size)
  const storedCopies = async () => {
    const { stdout } = await execFileAsync(
      'git',
      ['cat-file', '--batch-all-objects', '--batch-check=%(objectsize)'],
      { cwd: repo }
    )
    return stdout.split(/\r?\n/).filter((line) => line === String(size)).length
  }
  const passes: number[] = []
  for (let rewrite = 0; rewrite < 8; rewrite++) {
    const sessionId = rewrite % 2 ? 'other-chat' : 'chat'
    await writeFile(path.join(repo, 'big.slow'), randomBytes(size))
    const before = (await hashed()).length
    await warmer.start({
      sessionId,
      cwd: repo,
      wslDistro: null,
      checkpointRef: `${checkpointScopeRefPrefix(sessionId)}turn`,
      lockKey: 'repo'
    })
    if ((await hashed()).length > before) {
      passes.push(rewrite)
    }
    warmer.noteCaptured(sessionId, 'repo')
  }
  expect(await storedCopies()).toBe(3)
  expect(passes).toEqual([0, 1, 2, 3])
})

it('refuses other Git actions during a capture, but not during the background pass', async () => {
  const t = await setUp()
  await t.hold()
  const capturing = t.capture('turn-1')
  await t.hashedMoreThan(0)
  expect(await isGitWorktreeMutationInFlight(t.repo, {})).toBe(true)
  t.expireBudget()
  await capturing

  await t.hashedMoreThan(1)
  await vi.waitFor(
    async () => expect(await isGitWorktreeMutationInFlight(t.repo, {})).toBe(false),
    { timeout: 20_000 }
  )
  await t.release()
  expect((await t.keptIndex()).files).toContain('big.slow')
})

it('stops hashing the workspace before a file rewind writes to it', async () => {
  const t = await setUp()
  await t.capture('turn-1')
  await writeFile(path.join(t.repo, 'more.slow'), 'more\n')
  await t.hold()
  await t.captureUntilTimeout('turn-1', 'other-chat')

  const restored = await t.service.restoreForRewind({
    sessionId: 'chat',
    itemId: 'turn-1',
    operationId: 'rewind',
    isWorkspaceBusy: async () => {
      expect(await readdir(path.join(t.repo, '.git', 'objects'))).not.toContainEqual(
        expect.stringMatching(/^tmp_objdir-/)
      )
      await t.release()
      return false
    }
  })
  expect(restored).toEqual({ ok: true })
  expect(await readdir(t.repo)).not.toContain('more.slow')
})
