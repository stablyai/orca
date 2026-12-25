import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitExecOptions } from '../../git/command-runner/git-exec-options'
import type * as GitExecFileModule from '../../git/command-runner/git-exec-file'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../agent-session-journal/database/journal-domain-schema'
import { readJournalSqlDatabase } from '../agent-session-journal/chat-reads/journal-sql-database-read'
import { applyJournalWriterEffect } from '../agent-session-journal/journal-writer-effects'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { hasGitCheckpointRef } from './git-checkpoint-restore'
import { RewindCheckpointService, turnCheckpointRef } from './rewind-checkpoint-service'
import type { RewindCheckpointStorage } from './rewind-checkpoint-schema'

installRealWorkerThreadChildProcesses()

type RecordedGitCall = {
  args: readonly string[]
  cwd: string
  admissionTier: GitExecOptions['admissionTier']
}

type GitExecOverride = (
  args: string[],
  options: GitExecOptions,
  original: typeof GitExecFileModule.gitExecFileAsync
) => Promise<{ stdout: string; stderr: string }>

const recordedGitCalls: RecordedGitCall[] = []
let gitExecOverride: GitExecOverride | null = null

vi.mock('../../git/command-runner/git-exec-file', async (importOriginal) => {
  const actual = await importOriginal<typeof GitExecFileModule>()
  return {
    ...actual,
    gitExecFileAsync: async (args: string[], options: GitExecOptions) => {
      recordedGitCalls.push({
        args: [...args],
        cwd: options.cwd,
        admissionTier: options.admissionTier
      })
      if (gitExecOverride) {
        return gitExecOverride(args, options, actual.gitExecFileAsync)
      }
      return actual.gitExecFileAsync(args, options)
    }
  }
})

const execFileAsync = promisify(execFile)
const cleanupDirs: string[] = []
const cleanupDbs: Database.Database[] = []

afterEach(async () => {
  gitExecOverride = null
  recordedGitCalls.length = 0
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
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-rewind-cleanup-'))
  cleanupDirs.push(dir)
  await git(dir, ['init', '-b', 'main'])
  await writeFile(path.join(dir, 'tracked.txt'), 'v1\n', 'utf8')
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

describe('RewindCheckpoint cleanup admission tier, absence classification, and non-git capture', () => {
  it('retains cleanup debt on transient Git lock errors and clears it once the error resolves', async () => {
    const repo = await createRepo()
    const { storage } = createSqliteStorage()
    const warnings: string[] = []
    let now = 10_000
    const service = new RewindCheckpointService(
      storage,
      { ...silentLogger, warn: (message) => warnings.push(message) },
      () => now
    )

    const ref = turnCheckpointRef('sess-lock', 'orca:send:1')
    await git(repo, ['update-ref', ref, 'HEAD'])
    await storage.write({
      kind: 'upsert',
      row: {
        sessionId: 'sess-lock',
        itemId: 'orca:send:1',
        checkpointRef: ref,
        cwd: repo,
        wslDistro: null,
        gitCommonDir: path.join(repo, '.git'),
        status: 'deleting',
        capturedAt: 1
      }
    })

    gitExecOverride = async (args, options, original) => {
      if (args.includes('update-ref')) {
        throw Object.assign(new Error('fatal: cannot lock ref'), {
          code: 128,
          stderr: "fatal: Unable to create '.git/packed-refs.lock': File exists.\n"
        })
      }
      return original(args, options)
    }

    await service.drainDeletingCheckpoints()
    expect(warnings).toHaveLength(1)
    expect(await storage.read({ kind: 'list-session', sessionId: 'sess-lock' })).toHaveLength(1)
    expect(await hasGitCheckpointRef({ cwd: repo }, ref)).toBe(true)

    // Once the transient lock clears and backoff elapses, cleanup completes and drops the row.
    gitExecOverride = null
    now += 60_000
    await service.drainDeletingCheckpoints()
    expect(warnings).toHaveLength(1)
    expect(await storage.read({ kind: 'list-session', sessionId: 'sess-lock' })).toEqual([])
    expect(await hasGitCheckpointRef({ cwd: repo }, ref)).toBe(false)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'retains cleanup debt when stat on cwd fails with EACCES instead of treating it as absent',
    async () => {
      const parent = await mkdtemp(path.join(tmpdir(), 'orca-eacces-parent-'))
      cleanupDirs.push(parent)
      const folder = path.join(parent, 'child')
      await mkdir(folder)
      const { storage } = createSqliteStorage()
      const warnings: string[] = []
      const service = new RewindCheckpointService(storage, {
        ...silentLogger,
        warn: (message) => warnings.push(message)
      })
      await storage.write({
        kind: 'upsert',
        row: {
          sessionId: 'sess-eacces',
          itemId: 'orca:send:1',
          checkpointRef: turnCheckpointRef('sess-eacces', 'orca:send:1'),
          cwd: folder,
          wslDistro: null,
          gitCommonDir: null,
          status: 'deleting',
          capturedAt: 1
        }
      })

      await chmod(parent, 0o600)
      try {
        await service.drainDeletingCheckpoints()
      } finally {
        await chmod(parent, 0o700)
      }

      expect(warnings).toHaveLength(1)
      expect(await storage.read({ kind: 'list-session', sessionId: 'sess-eacces' })).toHaveLength(1)
    }
  )
})
