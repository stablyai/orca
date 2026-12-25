import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { migrateJournalDomainSchema } from '../agent-session-journal/journal-domain-schema'
import { readJournalSqlDatabase } from '../agent-session-journal/journal-sql-database-read'
import { applyJournalWriterEffect } from '../agent-session-journal/journal-writer-effects'
import type { RewindCheckpointStorage } from './rewind-checkpoint-schema'
import { RewindCheckpointService } from './rewind-checkpoint-service'

installRealWorkerThreadChildProcesses()

const execFileAsync = promisify(execFile)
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

async function setUp() {
  const repo = await mkdtemp(path.join(tmpdir(), 'orca-rewind-warmup-'))
  cleanups.push(() => rm(repo, { recursive: true, force: true, maxRetries: 5 }))
  await git(repo, ['init', '-b', 'main'])
  await git(repo, ['config', 'user.name', 'Test'])
  await git(repo, ['config', 'user.email', 'test@example.com'])
  // Hashing one of these files takes longer than the capture budget, like gigabytes of new files do.
  await git(repo, ['config', 'filter.slow.clean', 'echo %f >> .git/hashed && sleep 7 && cat'])
  await writeFile(path.join(repo, '.gitattributes'), '*.slow filter=slow\n')
  await git(repo, ['add', '.'])
  await git(repo, ['commit', '-m', 'initial'])
  await writeFile(path.join(repo, 'big.slow'), 'large\n')
  await writeFile(path.join(repo, 'notes.txt'), 'before\n')

  const logger = { info: () => {}, warn: () => {}, error: () => {} }
  const service = new RewindCheckpointService(createStorage(), logger)
  return {
    repo,
    service,
    indexes: path.join(repo, '.git', 'orca-checkpoint-indexes'),
    capture: (itemId: string, sessionId = 'chat') =>
      service.captureTurnBaseline({ sessionId, itemId, cwd: repo, wslDistro: null }),
    hashed: async () =>
      (await readFile(path.join(repo, '.git', 'hashed'), 'utf8')).trim().split('\n'),
    canRestore: async (itemId: string) =>
      (
        await service.checkRewindCheckpoint({
          sessionId: 'chat',
          itemId,
          isWorkspaceBusy: async () => false
        })
      ).canRestoreFiles,
    scratch: async () =>
      [
        ...(await readdir(path.join(repo, '.git'))),
        ...(await readdir(path.join(repo, '.git', 'objects')))
      ].filter((entry) => /^(?:orca-checkpoint-index-|tmp_objdir-)/.test(entry))
  }
}

// Three captures use up their 5 s budget and two passes hash a 7 s file.
it('recovers file rewind each time new files made a capture run out of time', async () => {
  const { repo, service, indexes, capture, canRestore, hashed, scratch } = await setUp()
  const warmedWith = (file: string) =>
    vi.waitFor(
      async () => {
        const [kept] = await readdir(indexes)
        const meta: { tree: string } = JSON.parse(
          await readFile(path.join(indexes, kept!, 'meta.json'), 'utf8')
        )
        expect(await git(repo, ['ls-tree', '--name-only', meta.tree])).toContain(file)
        expect(await scratch()).toEqual([])
      },
      { timeout: 30_000, interval: 100 }
    )

  // Two timeouts in a row also start the pause that skips further captures.
  await capture('turn-1')
  await capture('turn-2')
  expect(await canRestore('turn-2')).toBe(false)
  await warmedWith('big.slow')
  expect(await git(repo, ['for-each-ref', 'refs/orca/checkpoints'])).toBe('')

  await writeFile(path.join(repo, 'more.slow'), 'more\n')
  const hashedBefore = await hashed()
  await capture('turn-3')
  expect(await canRestore('turn-3')).toBe(false)
  await warmedWith('more.slow')
  expect((await hashed()).slice(hashedBefore.length)).not.toContain('big.slow')

  await capture('turn-4')
  expect(await canRestore('turn-4')).toBe(true)
  await writeFile(path.join(repo, 'notes.txt'), 'after\n')
  await rm(path.join(repo, 'big.slow'))
  expect(
    await service.restoreForRewind({
      sessionId: 'chat',
      itemId: 'turn-4',
      operationId: 'rewind',
      isWorkspaceBusy: async () => false
    })
  ).toEqual({ ok: true })
  expect(await readFile(path.join(repo, 'notes.txt'), 'utf8')).toBe('before\n')
  expect(await readFile(path.join(repo, 'big.slow'), 'utf8')).toBe('large\n')
}, 90_000)

// Two captures use up their 5 s budget.
it('stops hashing for a chat that is deleted during a slow capture', async () => {
  const { service, indexes, capture, hashed } = await setUp()
  const capturing = capture('turn-1')
  await vi.waitFor(async () => expect(await hashed()).toHaveLength(1), { timeout: 5_000 })

  await service.deleteSessionCheckpoints('chat')
  await capturing
  expect(await readdir(indexes).catch(() => [])).toEqual([])
  // Lasts as long as the capture budget, so a pass left over from the deleted chat hashes meanwhile.
  await capture('turn-1', 'other-chat')
  expect(await hashed()).toHaveLength(2)
}, 60_000)
