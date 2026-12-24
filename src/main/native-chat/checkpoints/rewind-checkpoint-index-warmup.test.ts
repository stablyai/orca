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

it('recovers file rewind after the first captures ran out of time', async () => {
  const repo = await mkdtemp(path.join(tmpdir(), 'orca-rewind-warmup-'))
  cleanups.push(() => rm(repo, { recursive: true, force: true, maxRetries: 5 }))
  await git(repo, ['init', '-b', 'main'])
  await git(repo, ['config', 'user.name', 'Test'])
  await git(repo, ['config', 'user.email', 'test@example.com'])
  // Hashing this file takes longer than the capture budget, like gigabytes of new files do.
  await git(repo, ['config', 'filter.slow.clean', 'sleep 7 && cat'])
  await writeFile(path.join(repo, '.gitattributes'), '*.slow filter=slow\n')
  await git(repo, ['add', '.'])
  await git(repo, ['commit', '-m', 'initial'])
  await writeFile(path.join(repo, 'big.slow'), 'large\n')
  await writeFile(path.join(repo, 'notes.txt'), 'before\n')

  const logger = { info: () => {}, warn: () => {}, error: () => {} }
  const service = new RewindCheckpointService(createStorage(), logger)
  const capture = (itemId: string) =>
    service.captureTurnBaseline({ sessionId: 'chat', itemId, cwd: repo, wslDistro: null })
  const canRestore = async (itemId: string) =>
    (
      await service.checkRewindCheckpoint({
        sessionId: 'chat',
        itemId,
        isWorkspaceBusy: async () => false
      })
    ).canRestoreFiles

  // Two timeouts in a row also start the pause that skips further captures.
  await capture('turn-1')
  await capture('turn-2')
  expect(await canRestore('turn-2')).toBe(false)

  const indexes = path.join(repo, '.git', 'orca-checkpoint-indexes')
  await vi.waitFor(
    async () => {
      const [kept] = await readdir(indexes)
      await readFile(path.join(indexes, kept!, 'meta.json'))
      expect((await readdir(path.join(repo, '.git'))).join()).not.toContain('checkpoint-index-')
    },
    { timeout: 30_000, interval: 100 }
  )
  expect(await git(repo, ['for-each-ref', 'refs/orca/checkpoints'])).toBe('')

  await capture('turn-3')
  expect(await canRestore('turn-3')).toBe(true)
  await writeFile(path.join(repo, 'notes.txt'), 'after\n')
  await rm(path.join(repo, 'big.slow'))
  expect(
    await service.restoreForRewind({
      sessionId: 'chat',
      itemId: 'turn-3',
      operationId: 'rewind',
      isWorkspaceBusy: async () => false
    })
  ).toEqual({ ok: true })
  expect(await readFile(path.join(repo, 'notes.txt'), 'utf8')).toBe('before\n')
  expect(await readFile(path.join(repo, 'big.slow'), 'utf8')).toBe('large\n')
}, 90_000)
