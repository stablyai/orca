import { execFile } from 'node:child_process'
import type * as FsPromises from 'node:fs/promises'
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitExecOptions } from '../../git/command-runner/git-exec-options'
import type * as GitExecFileModule from '../../git/command-runner/git-exec-file'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../agent-session-journal/database/journal-domain-schema'
import { readJournalSqlDatabase } from '../agent-session-journal/chat-reads/journal-sql-database-read'
import { applyJournalWriterEffect } from '../agent-session-journal/journal-writer-effects'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { runAdmittedWslGit } from '../../git/command-runner/host-routing/local-git-runtime-route'
import type * as DistroGateModule from '../../wsl/discovery/wsl-background-distro-gate'
import { noteWslDistroMayHaveStopped } from '../../wsl/discovery/wsl-background-distro-gate'
import { resetWslStoppedDistroHoldsForTests } from '../../wsl/filesystem/wsl-stopped-distro-hold'
import { lastKnownWslMappedDrives } from '../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import type * as DistroRegistryModule from '../../wsl/discovery/wsl-distro-registry-id'
import { hasGitCheckpointRef } from './git/git-checkpoint-restore'
import { RewindCheckpointService, turnCheckpointRef } from './rewind-checkpoint-service'
import type { RewindCheckpointStorage } from './rewind-checkpoint-schema'

installRealWorkerThreadChildProcesses()

type RecordedGitCall = {
  args: readonly string[]
  cwd: string
  distro: string | undefined
  admissionTier: GitExecOptions['admissionTier']
}

type GitExecOverride = (
  args: string[],
  options: GitExecOptions,
  original: typeof GitExecFileModule.gitExecFileAsync
) => Promise<{ stdout: string; stderr: string }>

const wsl = vi.hoisted(() => ({ running: new Set<string>(), registered: ['Ubuntu', 'Debian'] }))

vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGateModule>()),
  readWslDistroRunningState: async (distro: string) =>
    wsl.running.has(distro) ? 'running' : 'stopped'
}))
vi.mock('../../wsl/discovery/wsl-distro-registry-id', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroRegistryModule>()),
  readWslDistroRegistrations: async () =>
    wsl.registered.map((distro) => ({ id: distro, distro, version: 2 as const }))
}))

const openedOnDriveZ = vi.hoisted((): string[] => [])
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const recorded =
    <Args extends [unknown, ...unknown[]], Result>(read: (...args: Args) => Result) =>
    (...args: Args): Result => {
      if (String(args[0]).includes('Z:')) {
        openedOnDriveZ.push(String(args[0]))
      }
      return read(...args)
    }
  return {
    ...actual,
    stat: recorded(actual.stat),
    lstat: recorded(actual.lstat),
    realpath: recorded(actual.realpath)
  }
})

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
        distro: options.wslDistro,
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

  it.skipIf(process.platform === 'win32')(
    'leaves no ref lock when a stopped deletion is slow to react, so the retry succeeds',
    async () => {
      const repo = await createRepo()
      const { storage } = createSqliteStorage()
      let now = 10_000
      const service = new RewindCheckpointService(storage, silentLogger, () => now)
      const ref = turnCheckpointRef('sess-slow', 'orca:send:1')
      await git(repo, ['update-ref', ref, 'HEAD'])
      await git(repo, ['pack-refs', '--all'])
      await storage.write({
        kind: 'upsert',
        row: {
          sessionId: 'sess-slow',
          itemId: 'orca:send:1',
          checkpointRef: ref,
          cwd: repo,
          wslDistro: null,
          gitCommonDir: path.join(repo, '.git'),
          status: 'deleting',
          capturedAt: 1
        }
      })
      // A paused Git holds its locks and acts on SIGTERM only once resumed, like one stuck on slow storage.
      const hook = path.join(repo, '.git', 'hooks', 'reference-transaction')
      await mkdir(path.dirname(hook), { recursive: true })
      await writeFile(
        hook,
        `#!/bin/sh\n[ "$1" = prepared ] || exit 0\ntrap '' TERM\nkill -STOP $PPID\necho held >&2\nsleep 3\nkill -CONT $PPID\n`
      )
      await chmod(hook, 0o755)

      const held = new AbortController()
      let ended: Promise<void> | undefined
      gitExecOverride = async (args, options, original) =>
        original(
          args,
          args.includes('update-ref')
            ? {
                ...options,
                signal: held.signal,
                onStderr: () => held.abort(),
                observeChildTermination: (terminated) => (ended = terminated)
              }
            : options
        )
      await service.drainDeletingCheckpoints()
      await ended
      expect(held.signal.aborted).toBe(true)
      const gitFiles = await readdir(path.join(repo, '.git'), { recursive: true })
      expect(gitFiles.filter((file) => file.endsWith('.lock'))).toEqual([])

      gitExecOverride = null
      await rm(hook)
      now += 60_000
      await service.drainDeletingCheckpoints()
      expect(await storage.read({ kind: 'list-session', sessionId: 'sess-slow' })).toEqual([])
      expect(await hasGitCheckpointRef({ cwd: repo }, ref)).toBe(false)
    }
  )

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

  describe('WSL folders', () => {
    const { platform } = process
    const usePlatform = (value: string) => Object.defineProperty(process, 'platform', { value })
    beforeEach(() => {
      usePlatform('win32')
      resetWslStoppedDistroHoldsForTests()
      wsl.running.clear()
    })
    afterEach(() => usePlatform(platform))

    /** One row of a deleted chat, whose refs still have to be removed. */
    async function leaveRow(
      storage: RewindCheckpointStorage,
      distro: string,
      cwd?: string,
      wslDistro: string | null = cwd ? distro : null
    ) {
      const sessionId = `sess-${distro}`
      const itemId = 'orca:send:1'
      await storage.write({
        kind: 'upsert',
        row: {
          sessionId,
          itemId,
          checkpointRef: turnCheckpointRef(sessionId, itemId),
          cwd: cwd ?? `\\\\wsl.localhost\\${distro}\\home\\dev\\repo`,
          wslDistro,
          gitCommonDir: cwd ? null : '/home/dev/repo/.git',
          status: 'deleting',
          capturedAt: 1
        }
      })
    }
    const distrosOfGitCalls = () => [...new Set(recordedGitCalls.map((call) => call.distro))]
    const chatsLeft = async (storage: RewindCheckpointStorage) =>
      (await storage.read({ kind: 'list-deleting', limit: 64 })).map((row) => row.sessionId).sort()

    it('never starts a stopped distro, and keeps its rows until it runs', async () => {
      const { storage } = createSqliteStorage()
      const service = new RewindCheckpointService(storage, silentLogger, () => 10_000)
      await leaveRow(storage, 'Ubuntu')
      await leaveRow(storage, 'Debian')
      await leaveRow(storage, 'Removed')
      await leaveRow(storage, 'RemovedToo', 'C:\\dev\\repo')
      await leaveRow(storage, 'RemovedRuntime', '\\\\wsl.localhost\\Debian\\home\\dev\\other')
      wsl.running.add('Debian')
      gitExecOverride = async () => ({ stdout: '', stderr: '' })

      await service.drainDeletingCheckpoints()
      expect(distrosOfGitCalls()).toEqual(['Debian'])
      // A removed distro took its refs along; those on C: or in a running distro still exist.
      expect(await chatsLeft(storage)).toEqual([
        'sess-RemovedRuntime',
        'sess-RemovedToo',
        'sess-Ubuntu'
      ])

      resetWslStoppedDistroHoldsForTests()
      wsl.running.add('Ubuntu')
      await service.drainDeletingCheckpoints()
      expect(distrosOfGitCalls()).toEqual(['Debian', 'Ubuntu'])
      expect(await chatsLeft(storage)).toEqual(['sess-RemovedRuntime', 'sess-RemovedToo'])
    })

    it('opens nothing on a drive mapped into a stopped distro', async () => {
      const { storage } = createSqliteStorage()
      const service = new RewindCheckpointService(storage, silentLogger, () => 10_000)
      lastKnownWslMappedDrives.set('Z', {
        share: '\\\\wsl.localhost\\Ubuntu',
        at: 1,
        lookup: 'read'
      })
      try {
        await leaveRow(storage, 'Ubuntu', 'Z:\\home\\dev\\repo', null)
        await service.drainDeletingCheckpoints()
        expect(openedOnDriveZ).toEqual([])
        expect(recordedGitCalls).toEqual([])
        expect(await chatsLeft(storage)).toEqual(['sess-Ubuntu'])

        resetWslStoppedDistroHoldsForTests()
        wsl.running.add('Ubuntu')
        await service.drainDeletingCheckpoints()
        expect(openedOnDriveZ).not.toEqual([])
      } finally {
        lastKnownWslMappedDrives.delete('Z')
      }
    })

    it('keeps the rows when wsl.exe fails, which does not mean the repository is gone', async () => {
      const { storage } = createSqliteStorage()
      let now = 10_000
      const service = new RewindCheckpointService(storage, silentLogger, () => now)
      await leaveRow(storage, 'Ubuntu')
      wsl.running.add('Ubuntu')
      gitExecOverride = async () => {
        throw Object.assign(new Error('wsl.exe failed'), {
          code: 4294967295,
          stdout: '',
          stderr: ''
        })
      }

      await service.drainDeletingCheckpoints()
      expect(await chatsLeft(storage)).toEqual(['sess-Ubuntu'])

      // Retried only after the delay, and then cleaned.
      const callsBefore = recordedGitCalls.length
      gitExecOverride = async () => ({ stdout: '', stderr: '' })
      await service.drainDeletingCheckpoints()
      expect(recordedGitCalls).toHaveLength(callsBefore)
      now += 60_000
      await service.drainDeletingCheckpoints()
      expect(await chatsLeft(storage)).toEqual([])
    })

    // An interactive bash without a terminal, as in the login-shell route, always prints this.
    const bashNoise =
      'bash: cannot set terminal process group (-1): Inappropriate ioctl for device\nbash: no job control in this shell\n'
    it.each([
      ['rev-parse', bashNoise],
      ['for-each-ref', '']
    ])(
      'starts nothing and keeps the rows when a stop cuts off %s unnoticed',
      async (cutOff, stderr) => {
        const { storage } = createSqliteStorage()
        const service = new RewindCheckpointService(storage, silentLogger, () => 10_000)
        await leaveRow(storage, 'Ubuntu')
        wsl.running.add('Ubuntu')
        gitExecOverride = async (args) => {
          if (args.includes(cutOff)) {
            throw Object.assign(new Error('cut off'), { code: 1, stdout: '', stderr })
          }
          return { stdout: '', stderr: '' }
        }

        await service.deleteSessionCheckpoints('sess-Ubuntu')
        expect(recordedGitCalls.at(-1)?.args).toContain(cutOff)
        expect(recordedGitCalls).toHaveLength(cutOff === 'rev-parse' ? 1 : 2)
        expect(await chatsLeft(storage)).toEqual(['sess-Ubuntu'])
      }
    )

    it('still removes a checkpoint whose chat was deleted while it was being taken', async () => {
      const { storage } = createSqliteStorage()
      const service = new RewindCheckpointService(storage, silentLogger, () => 10_000)
      const cwd = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo'
      const publishing = Promise.withResolvers<void>()
      const publish = Promise.withResolvers<void>()
      gitExecOverride = async (args) => {
        if (args.includes('update-ref')) {
          publishing.resolve()
          await publish.promise
        }
        if (args.includes('--is-inside-work-tree')) {
          return { stdout: 'true\n', stderr: '' }
        }
        return args.includes('--show-prefix')
          ? {
              stdout: '/home/dev/repo/.git\n/home/dev/repo/.git/index\n/home/dev/repo\n\n',
              stderr: ''
            }
          : { stdout: `${'a'.repeat(40)}\n`, stderr: '' }
      }
      wsl.running.add('Ubuntu')
      const capture = service.captureTurnBaseline({
        sessionId: 'deleted',
        itemId: 'turn',
        cwd,
        wslDistro: null
      })
      await publishing.promise
      wsl.running.clear()
      resetWslStoppedDistroHoldsForTests()
      await service.deleteSessionCheckpoints('deleted')
      publish.resolve()
      await capture
      const rows = await storage.read({ kind: 'list-session', sessionId: 'deleted' })
      expect(rows.map((row) => row.status)).toEqual(['deleting'])
    })

    it('runs no second Git call once the distro stopped', async () => {
      const { storage } = createSqliteStorage()
      const service = new RewindCheckpointService(storage, silentLogger, () => 10_000)
      await leaveRow(storage, 'Ubuntu')
      wsl.running.add('Ubuntu')
      const started: string[][] = []
      gitExecOverride = async (args, options) =>
        runAdmittedWslGit(options, async () => {
          started.push(args)
          noteWslDistroMayHaveStopped('Ubuntu')
          throw Object.assign(new Error('folder is gone'), { code: 128, stdout: '', stderr: '' })
        })

      await service.drainDeletingCheckpoints()
      expect(started).toEqual([['rev-parse', '--git-common-dir']])
      expect(await chatsLeft(storage)).toEqual(['sess-Ubuntu'])
    })
  })
})
