import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../agent-session-journal/journal-domain-schema'
import { readJournalSqlDatabase } from '../agent-session-journal/journal-sql-database-read'
import { applyJournalWriterEffect } from '../agent-session-journal/journal-writer-effects'
import {
  ADMISSION_CAP_ROWS_PER_SESSION,
  BASELINE_CAPTURE_BUDGET_MS,
  TIMEOUT_STREAK_SKIP_THRESHOLD
} from './rewind-checkpoint-budget'
import { resolveWorkspaceScope, WorkspaceLockMap } from './rewind-checkpoint-workspace-fence'
import { RewindCheckpointService } from './rewind-checkpoint-service'
import type { RewindCheckpointStorage } from './rewind-checkpoint-schema'

const execFileAsync = promisify(execFile)

const cleanupDirs: string[] = []
const cleanupDbs: Database.Database[] = []

afterEach(async () => {
  vi.useRealTimers()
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
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-rewind-conc-'))
  cleanupDirs.push(dir)
  await git(dir, ['init', '-b', 'main'])
  await mkdir(path.join(dir, 'packages', 'a', 'nested'), { recursive: true })
  await mkdir(path.join(dir, 'packages', 'b'), { recursive: true })
  await writeFile(path.join(dir, 'tracked.txt'), 'v1\n', 'utf8')
  await writeFile(path.join(dir, 'packages', 'a', 'file.txt'), 'a1\n', 'utf8')
  await writeFile(path.join(dir, 'packages', 'b', 'file.txt'), 'b1\n', 'utf8')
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

async function flushMicrotasks(turns = 16): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve()
  }
}

describe('RewindCheckpointService restore concurrency fence (STA-23198)', () => {
  it('blocks overlapping sibling sends across ancestor, descendant, sibling subdir, and symlink cwds without self-deadlock', async () => {
    const repo = await createRepo()
    const pkgA = path.join(repo, 'packages', 'a')
    const pkgANested = path.join(pkgA, 'nested')
    const pkgB = path.join(repo, 'packages', 'b')
    const aliasBase = await mkdtemp(path.join(tmpdir(), 'orca-rewind-alias-'))
    cleanupDirs.push(aliasBase)
    const symlinkRepo = path.join(aliasBase, 'repo-link')
    await symlink(repo, symlinkRepo)
    const unrelatedRepo = await createRepo()
    const linkedWorktree = path.join(path.dirname(repo), `${path.basename(repo)}-wt2`)
    cleanupDirs.push(linkedWorktree)
    await git(repo, ['worktree', 'add', '-b', 'wt2', linkedWorktree])

    const { storage } = createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)

    await service.captureTurnBaseline({
      sessionId: 'sess-rewind',
      itemId: 'orca:send:r1',
      cwd: pkgA,
      wslDistro: null
    })
    await writeFile(path.join(pkgA, 'file.txt'), 'a2\n', 'utf8')

    const restoreEntered = Promise.withResolvers<void>()
    const releaseRestore = Promise.withResolvers<void>()
    const restorePromise = service.restoreForRewind({
      sessionId: 'sess-rewind',
      itemId: 'orca:send:r1',
      operationId: 'op-overlap',
      isWorkspaceBusy: async () => {
        restoreEntered.resolve()
        await releaseRestore.promise
        return false
      }
    })
    await restoreEntered.promise

    // Rewinding session itself must not deadlock on its own active restore fence
    await service.waitForWorkspaceRestore(pkgA, null, undefined, 'sess-rewind')

    // Unrelated repo and separate linked worktree must NOT be blocked
    await service.waitForWorkspaceRestore(unrelatedRepo, null, undefined, 'sess-other')
    await service.waitForWorkspaceRestore(linkedWorktree, null, undefined, 'sess-wt2')

    const settled = new Set<string>()
    const overlapping = [
      ['exact', pkgA],
      ['ancestor', repo],
      ['descendant', pkgANested],
      ['sibling-subdir', pkgB],
      ['symlink', path.join(symlinkRepo, 'packages', 'a')]
    ] as const

    const siblingWaits = overlapping.map(([label, cwd]) =>
      service.waitForWorkspaceRestore(cwd, null, undefined, `sess-${label}`).then(() => {
        settled.add(label)
      })
    )

    // Resolve every scope explicitly so all async fs probes finish before asserting still-blocked state.
    await Promise.all(overlapping.map(([, cwd]) => resolveWorkspaceScope(cwd, null)))
    await flushMicrotasks()
    expect([...settled]).toEqual([])

    releaseRestore.resolve()
    const outcome = await restorePromise
    expect(outcome).toEqual({ ok: true })
    await Promise.all(siblingWaits)
    expect(settled.size).toBe(overlapping.length)
  })

  it('blocks sibling capture past the 5s capture budget, at row cap, and under timeout backoff until restore completes', async () => {
    const repo = await createRepo()
    const { db, storage } = createSqliteStorage()
    let clock = 1_000_000
    let stallCapturingWrites = false
    const warnings: string[] = []
    const recordingLogger = {
      info: () => {},
      warn: (message: string) => {
        warnings.push(message)
      },
      error: () => {}
    }
    const wrappedStorage: RewindCheckpointStorage = {
      get readOnly() {
        return storage.readOnly
      },
      get isClosed() {
        return storage.isClosed
      },
      read: (operation, signal) => storage.read(operation, signal),
      write: (operation) => {
        if (
          stallCapturingWrites &&
          operation.kind === 'upsert' &&
          operation.row.status === 'capturing'
        ) {
          return new Promise<never>(() => {})
        }
        return storage.write(operation)
      }
    }
    const service = new RewindCheckpointService(wrappedStorage, recordingLogger, () => clock)

    await service.captureTurnBaseline({
      sessionId: 'sess-rewind',
      itemId: 'orca:send:r1',
      cwd: repo,
      wslDistro: null
    })

    // Seed sibling session at ADMISSION_CAP_ROWS_PER_SESSION
    const insertRow = db.prepare(
      `INSERT INTO journal_rewind_checkpoints
        (session_id, item_id, checkpoint_ref, cwd, wsl_distro, git_common_dir, status, captured_at)
       VALUES (?, ?, ?, ?, NULL, NULL, 'ready', ?)`
    )
    for (let i = 0; i < ADMISSION_CAP_ROWS_PER_SESSION; i++) {
      insertRow.run('sess-capped', `orca:send:c-${i}`, `refs/orca/checkpoints/c/${i}`, repo, clock)
    }

    vi.useFakeTimers()

    // Trip timeout backoff on `repo` BEFORE restore starts (TIMEOUT_STREAK_SKIP_THRESHOLD timeouts)
    stallCapturingWrites = true
    for (let i = 0; i < TIMEOUT_STREAK_SKIP_THRESHOLD; i++) {
      const p = service.captureTurnBaseline({
        sessionId: 'sess-backoff',
        itemId: `orca:send:to-${i}`,
        cwd: repo,
        wslDistro: null
      })
      await vi.advanceTimersByTimeAsync(BASELINE_CAPTURE_BUDGET_MS + 1)
      await p
    }
    stallCapturingWrites = false

    const restoreEntered = Promise.withResolvers<void>()
    const releaseRestore = Promise.withResolvers<void>()
    const restorePromise = service.restoreForRewind({
      sessionId: 'sess-rewind',
      itemId: 'orca:send:r1',
      operationId: 'op-long',
      isWorkspaceBusy: async () => {
        restoreEntered.resolve()
        await releaseRestore.promise
        return false
      }
    })
    await restoreEntered.promise

    let normalDone = false
    let cappedDone = false
    let backoffDone = false
    const normalCapture = service
      .captureTurnBaseline({
        sessionId: 'sess-normal',
        itemId: 'orca:send:n1',
        cwd: repo,
        wslDistro: null
      })
      .then(() => {
        normalDone = true
      })
    const cappedCapture = service
      .captureTurnBaseline({
        sessionId: 'sess-capped',
        itemId: 'orca:send:cap-new',
        cwd: repo,
        wslDistro: null
      })
      .then(() => {
        cappedDone = true
      })
    const backoffCapture = service
      .captureTurnBaseline({
        sessionId: 'sess-backoff',
        itemId: 'orca:send:bo-new',
        cwd: repo,
        wslDistro: null
      })
      .then(() => {
        backoffDone = true
      })

    // Advance well past the 5s baseline capture budget while restore is still active
    await vi.advanceTimersByTimeAsync(BASELINE_CAPTURE_BUDGET_MS * 3)
    expect(normalDone).toBe(false)
    expect(cappedDone).toBe(false)
    expect(backoffDone).toBe(false)
    expect(warnings).not.toContain('skipping rewind baseline after repeated capture timeouts')

    // Abort signal unblocks a waiting sibling cleanly without hanging
    const abortController = new AbortController()
    let abortedDone = false
    const abortedCapture = service
      .captureTurnBaseline({
        sessionId: 'sess-aborted',
        itemId: 'orca:send:ab1',
        cwd: repo,
        wslDistro: null,
        signal: abortController.signal
      })
      .then(() => {
        abortedDone = true
      })
    await flushMicrotasks()
    expect(abortedDone).toBe(false)
    abortController.abort(new Error('stopped'))
    await abortedCapture
    expect(abortedDone).toBe(true)

    vi.useRealTimers()
    releaseRestore.resolve()
    expect(await restorePromise).toEqual({ ok: true })
    await Promise.all([normalCapture, cappedCapture, backoffCapture])
    expect(normalDone).toBe(true)
    expect(cappedDone).toBe(true)
    expect(backoffDone).toBe(true)
    expect(warnings).toContain('skipping rewind baseline after repeated capture timeouts')
  })

  it('fences overlapping WSL ancestor/descendant paths case-insensitively by distro without blocking other distros', async () => {
    const locks = new WorkspaceLockMap()
    const restoreEntered = Promise.withResolvers<void>()
    const releaseRestore = Promise.withResolvers<void>()
    const restorePromise = locks.runRestore(
      '/home/dev/repo/',
      'Ubuntu',
      async () => {
        restoreEntered.resolve()
        await releaseRestore.promise
      },
      { sessionId: 'sess-wsl-rewind' }
    )
    await restoreEntered.promise

    // Different WSL distro and sibling unrelated folder must not block
    await locks.waitForActiveRestore('/home/dev/repo', 'Debian', undefined, 'sess-debian')
    await locks.waitForActiveRestore('/home/dev/repo-other', 'Ubuntu', undefined, 'sess-other')

    let childUnblocked = false
    let parentUnblocked = false
    const childWait = locks
      .waitForActiveRestore('/home/dev/repo/packages/web', 'ubuntu', undefined, 'sess-child')
      .then(() => {
        childUnblocked = true
      })
    const parentWait = locks
      .waitForActiveRestore('/home/dev', 'UBUNTU', undefined, 'sess-parent')
      .then(() => {
        parentUnblocked = true
      })

    await flushMicrotasks()
    expect(childUnblocked).toBe(false)
    expect(parentUnblocked).toBe(false)

    releaseRestore.resolve()
    await restorePromise
    await Promise.all([childWait, parentWait])
    expect(childUnblocked).toBe(true)
    expect(parentUnblocked).toBe(true)
  })
})
