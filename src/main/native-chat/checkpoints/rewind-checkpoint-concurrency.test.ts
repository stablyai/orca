import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../agent-session-journal/database/journal-domain-schema'
import { readJournalSqlDatabase } from '../agent-session-journal/chat-reads/journal-sql-database-read'
import type { JournalLifecycleBatchInput } from '../agent-session-journal/journal-store-contracts'
import { applyJournalWriterEffect } from '../agent-session-journal/journal-writer-effects'
import {
  ACTIVE_RESTORE_SCOPE_TIMEOUT_MS,
  ACTIVE_RESTORE_WAIT_TIMEOUT_MS,
  ADMISSION_CAP_ROWS_PER_SESSION,
  BASELINE_CAPTURE_BUDGET_MS,
  TIMEOUT_STREAK_SKIP_THRESHOLD,
  WORKSPACE_RESTORE_WAIT_TIMEOUT_MESSAGE,
  WorkspaceRestoreWaitTimeoutError
} from './rewind-checkpoint-budget'
import { resolveWorkspaceScope, WorkspaceLockMap } from './rewind-checkpoint-workspace-fence'
import type * as RewindCheckpointWorkspaceScopeModule from './rewind-checkpoint-workspace-scope'
import type { WorkspaceScope } from './rewind-checkpoint-workspace-scope'
import { RewindCheckpointService } from './rewind-checkpoint-service'
import type { RewindCheckpointStorage } from './rewind-checkpoint-schema'
import { beginSubmissionHandover } from '../agent-session-wire/delivery/structured-agent-session-handover'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'

installRealWorkerThreadChildProcesses()

type ScopeProbeOverride = (
  cwd: string,
  wslDistro: string | null,
  options:
    | { resolveWslTopLevel?: boolean; resolveWslRealPath?: boolean; signal?: AbortSignal }
    | undefined,
  original: typeof resolveWorkspaceScope
) => Promise<WorkspaceScope>

let scopeProbeOverride: ScopeProbeOverride | null = null

vi.mock('./rewind-checkpoint-workspace-scope', async (importOriginal) => {
  const actual = await importOriginal<typeof RewindCheckpointWorkspaceScopeModule>()
  return {
    ...actual,
    resolveWorkspaceScope: (
      cwd: string,
      wslDistro: string | null,
      options?: { resolveWslTopLevel?: boolean; resolveWslRealPath?: boolean; signal?: AbortSignal }
    ) =>
      scopeProbeOverride
        ? scopeProbeOverride(cwd, wslDistro, options, actual.resolveWorkspaceScope)
        : actual.resolveWorkspaceScope(cwd, wslDistro, options)
  }
})

const execFileAsync = promisify(execFile)

const cleanupDirs: string[] = []
const cleanupDbs: Database.Database[] = []

afterEach(async () => {
  scopeProbeOverride = null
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

describe('RewindCheckpointService bounded restore fence wait and abort-aware scope checks (STA-23231)', () => {
  it('fails closed at the bounded deadline on a stalled restore without releasing the fence early', async () => {
    const repo = await createRepo()
    const { storage } = createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)

    await service.captureTurnBaseline({
      sessionId: 'sess-rewind',
      itemId: 'orca:send:r1',
      cwd: repo,
      wslDistro: null
    })

    const restoreEntered = Promise.withResolvers<void>()
    const releaseRestore = Promise.withResolvers<void>()
    const restorePromise = service.restoreForRewind({
      sessionId: 'sess-rewind',
      itemId: 'orca:send:r1',
      operationId: 'op-stalled',
      workspaceId: 'ws-stalled',
      isWorkspaceBusy: async () => {
        restoreEntered.resolve()
        await releaseRestore.promise
        return false
      }
    })
    await restoreEntered.promise

    vi.useFakeTimers()

    let freshOutcome: unknown = 'pending'
    let followUpOutcome: unknown = 'pending'
    let workspaceOnlyOutcome: unknown = 'pending'
    const freshSend = service
      .captureTurnBaseline({
        sessionId: 'sess-fresh',
        itemId: 'orca:send:f1',
        cwd: repo,
        wslDistro: null,
        workspaceId: 'ws-stalled'
      })
      .then(
        () => {
          freshOutcome = 'resolved'
        },
        (error) => {
          freshOutcome = error
        }
      )
    const followUpSend = service
      .waitForWorkspaceRestore(repo, null, undefined, 'sess-followup', 'ws-stalled')
      .then(
        () => {
          followUpOutcome = 'resolved'
        },
        (error) => {
          followUpOutcome = error
        }
      )
    const workspaceOnlySend = service
      .waitForWorkspaceRestore(null, null, undefined, 'sess-ws-only', 'ws-stalled')
      .then(
        () => {
          workspaceOnlyOutcome = 'resolved'
        },
        (error) => {
          workspaceOnlyOutcome = error
        }
      )

    await vi.advanceTimersByTimeAsync(ACTIVE_RESTORE_WAIT_TIMEOUT_MS - 1)
    expect(freshOutcome).toBe('pending')
    expect(followUpOutcome).toBe('pending')
    expect(workspaceOnlyOutcome).toBe('pending')

    await vi.advanceTimersByTimeAsync(1)
    await Promise.all([freshSend, followUpSend, workspaceOnlySend])
    for (const outcome of [freshOutcome, followUpOutcome, workspaceOnlyOutcome]) {
      expect(outcome).toBeInstanceOf(WorkspaceRestoreWaitTimeoutError)
      if (outcome instanceof WorkspaceRestoreWaitTimeoutError) {
        expect(outcome.message).toBe(WORKSPACE_RESTORE_WAIT_TIMEOUT_MESSAGE)
      }
    }

    // STA-23198 invariant: fence MUST stay active while the stalled restore has not settled.
    expect(service.hasActiveRestore()).toBe(true)
    let laterSettled = false
    const laterSend = service
      .waitForWorkspaceRestore(repo, null, undefined, 'sess-later', 'ws-stalled')
      .then(() => {
        laterSettled = true
      })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(laterSettled).toBe(false)

    vi.useRealTimers()
    releaseRestore.resolve()
    expect(await restorePromise).toEqual({ ok: true })
    await laterSend
    expect(laterSettled).toBe(true)
    expect(service.hasActiveRestore()).toBe(false)
  })

  it('unwinds immediately on AbortSignal and fails closed within budget when catch re-probes a stalled mount', async () => {
    const repo = await createRepo()
    const hungMount = path.join(path.dirname(repo), 'hung-mount-dir')
    const { storage } = createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)

    await service.captureTurnBaseline({
      sessionId: 'sess-other-restore',
      itemId: 'orca:send:r1',
      cwd: repo,
      wslDistro: null
    })

    let probeCallsForHungMount = 0
    const hungProbeEntered = Promise.withResolvers<void>()
    let catchProbeEntered = Promise.withResolvers<void>()
    scopeProbeOverride = (cwd, wslDistro, options, original) => {
      if (cwd === hungMount) {
        probeCallsForHungMount += 1
        if (probeCallsForHungMount === 1) {
          hungProbeEntered.resolve()
        } else {
          catchProbeEntered.resolve()
        }
        return new Promise<WorkspaceScope>(() => {})
      }
      return original(cwd, wslDistro, options)
    }

    vi.useFakeTimers()

    // Case A: caller aborts while timed-out capture catch is probing a stalled mount.
    const abortController = new AbortController()
    let abortedOutcome: unknown = 'pending'
    const abortedCapture = service
      .captureTurnBaseline({
        sessionId: 'sess-aborted-hung',
        itemId: 'orca:send:h1',
        cwd: hungMount,
        wslDistro: null,
        signal: abortController.signal
      })
      .then(
        () => {
          abortedOutcome = 'resolved'
        },
        (error) => {
          abortedOutcome = error
        }
      )
    await hungProbeEntered.promise

    // Start an active restore on another workspace while the hung capture is in flight.
    const restoreEntered = Promise.withResolvers<void>()
    const releaseRestore = Promise.withResolvers<void>()
    const restorePromise = service.restoreForRewind({
      sessionId: 'sess-other-restore',
      itemId: 'orca:send:r1',
      operationId: 'op-other',
      isWorkspaceBusy: async () => {
        restoreEntered.resolve()
        await releaseRestore.promise
        return false
      }
    })
    await restoreEntered.promise

    // Expire the 5s capture budget so catch enters hasOverlappingActiveRestore on the stalled mount.
    await vi.advanceTimersByTimeAsync(BASELINE_CAPTURE_BUDGET_MS)
    await catchProbeEntered.promise
    expect(abortedOutcome).toBe('pending')

    // Aborting the send must unwind the catch probe immediately instead of hanging forever.
    abortController.abort(new Error('stopped'))
    await abortedCapture
    expect(abortedOutcome).toBe('resolved')

    // Case B: without caller abort, a stalled scope probe while another restore is active fails closed at budget.
    probeCallsForHungMount = 0
    catchProbeEntered = Promise.withResolvers<void>()
    let failClosedOutcome: unknown = 'pending'
    const failClosedCapture = service
      .captureTurnBaseline({
        sessionId: 'sess-fail-closed-hung',
        itemId: 'orca:send:h2',
        cwd: hungMount,
        wslDistro: null
      })
      .then(
        () => {
          failClosedOutcome = 'resolved'
        },
        (error) => {
          failClosedOutcome = error
        }
      )
    await flushMicrotasks()
    await vi.advanceTimersByTimeAsync(ACTIVE_RESTORE_WAIT_TIMEOUT_MS - 1)
    expect(failClosedOutcome).toBe('pending')
    await vi.advanceTimersByTimeAsync(1)
    await failClosedCapture
    expect(failClosedOutcome).toBeInstanceOf(WorkspaceRestoreWaitTimeoutError)

    // Case C: when a capture starts before any restore, times out at 5s, and catch hits the stalled mount while a restore is active,
    // catch fails closed at ACTIVE_RESTORE_SCOPE_TIMEOUT_MS without re-entering waitForWorkspaceRestore for another 30s.
    vi.useRealTimers()
    releaseRestore.resolve()
    expect(await restorePromise).toEqual({ ok: true })

    vi.useFakeTimers()
    const runProbeEnteredC = Promise.withResolvers<void>()
    const catchProbeEnteredC = Promise.withResolvers<void>()
    let callsC = 0
    scopeProbeOverride = (cwd, wslDistro, options, original) => {
      if (cwd === hungMount) {
        callsC += 1
        if (callsC === 1) {
          runProbeEnteredC.resolve()
        } else if (callsC === 2) {
          catchProbeEnteredC.resolve()
        }
        return new Promise<WorkspaceScope>(() => {})
      }
      return original(cwd, wslDistro, options)
    }

    let catchTimeoutOutcome: unknown = 'pending'
    const catchTimeoutCapture = service
      .captureTurnBaseline({
        sessionId: 'sess-catch-timeout',
        itemId: 'orca:send:h3',
        cwd: hungMount,
        wslDistro: null
      })
      .then(
        () => {
          catchTimeoutOutcome = 'resolved'
        },
        (error) => {
          catchTimeoutOutcome = error
        }
      )
    await runProbeEnteredC.promise

    const restoreEntered2 = Promise.withResolvers<void>()
    const releaseRestore2 = Promise.withResolvers<void>()
    const restorePromise2 = service.restoreForRewind({
      sessionId: 'sess-other-restore',
      itemId: 'orca:send:r1',
      operationId: 'op-other-2',
      isWorkspaceBusy: async () => {
        restoreEntered2.resolve()
        await releaseRestore2.promise
        return false
      }
    })
    await restoreEntered2.promise

    await vi.advanceTimersByTimeAsync(BASELINE_CAPTURE_BUDGET_MS)
    await catchProbeEnteredC.promise
    await vi.advanceTimersByTimeAsync(ACTIVE_RESTORE_SCOPE_TIMEOUT_MS - 1)
    expect(catchTimeoutOutcome).toBe('pending')
    await vi.advanceTimersByTimeAsync(1)
    await catchTimeoutCapture
    expect(catchTimeoutOutcome).toBeInstanceOf(WorkspaceRestoreWaitTimeoutError)
    expect(callsC).toBe(2)

    vi.useRealTimers()
    releaseRestore2.resolve()
    expect(await restorePromise2).toEqual({ ok: true })
  })

  it('reuses resolved scope across catch and finally without re-probing realpath/stat after capture timeout', async () => {
    const repo = await createRepo()
    const { storage } = createSqliteStorage()
    let stallCapturing = false
    const capturingEntered = Promise.withResolvers<void>()
    const wrappedStorage: RewindCheckpointStorage = {
      get readOnly() {
        return storage.readOnly
      },
      get isClosed() {
        return storage.isClosed
      },
      read: (operation, signal) => storage.read(operation, signal),
      write: (operation) => {
        if (stallCapturing && operation.kind === 'upsert' && operation.row.status === 'capturing') {
          capturingEntered.resolve()
          return new Promise<never>(() => {})
        }
        return storage.write(operation)
      }
    }
    const service = new RewindCheckpointService(wrappedStorage, silentLogger)
    await service.captureTurnBaseline({
      sessionId: 'sess-rewind',
      itemId: 'orca:send:r1',
      cwd: repo,
      wslDistro: null
    })

    let nonRestoreProbes = 0
    const restoreScopeFinished = Promise.withResolvers<void>()
    scopeProbeOverride = async (cwd, wslDistro, options, original) => {
      if (cwd === repo && !options?.resolveWslTopLevel) {
        nonRestoreProbes += 1
        if (nonRestoreProbes > 1) {
          return new Promise<WorkspaceScope>(() => {})
        }
      }
      const scope = await original(cwd, wslDistro, options)
      if (cwd === repo && options?.resolveWslTopLevel) {
        restoreScopeFinished.resolve()
      }
      return scope
    }

    vi.useFakeTimers()
    stallCapturing = true
    let settled = false
    const siblingCapture = service
      .captureTurnBaseline({
        sessionId: 'sess-sibling',
        itemId: 'orca:send:s1',
        cwd: repo,
        wslDistro: null
      })
      .then(() => {
        settled = true
      })
    await capturingEntered.promise

    // Start overlapping restore mid-flight while sibling capture is stalled in storage write.
    const restoreEntered = Promise.withResolvers<void>()
    const releaseRestore = Promise.withResolvers<void>()
    const restorePromise = service.restoreForRewind({
      sessionId: 'sess-rewind',
      itemId: 'orca:send:r1',
      operationId: 'op-midflight',
      isWorkspaceBusy: async () => {
        restoreEntered.resolve()
        await releaseRestore.promise
        return false
      }
    })
    await restoreScopeFinished.promise
    await flushMicrotasks()
    expect(service.hasActiveRestore()).toBe(true)

    // Expire sibling's 5s capture budget: catch and finally must reuse the scope from run() without calling resolveWorkspaceScope again.
    await vi.advanceTimersByTimeAsync(BASELINE_CAPTURE_BUDGET_MS)
    await restoreEntered.promise
    expect(nonRestoreProbes).toBe(1)
    expect(settled).toBe(false)

    vi.useRealTimers()
    releaseRestore.resolve()
    expect(await restorePromise).toEqual({ ok: true })
    await siblingCapture
    expect(settled).toBe(true)
    expect(nonRestoreProbes).toBe(1)
  })

  it.each(['fresh', 'follow-up'] as const)(
    'rejects a %s handover without dispatching to the provider when the restore fence times out',
    async (kind) => {
      const dispatch = vi.fn()
      const resolveDispatch = vi.fn()
      const captureTurnBaseline = vi.fn(async () => {
        throw new WorkspaceRestoreWaitTimeoutError()
      })
      const handoverCtx = {
        sessionId: 'sess-handover',
        journal: {
          reads: {
            itemBody: async () => ({
              kind: 'message' as const,
              role: 'user' as const,
              blocks: [{ type: 'text' as const, text: 'hello' }]
            }),
            submission: async () => null,
            automationResultNotes: async () => ({ items: [], submissions: [] })
          },
          prepareHandover: async () => ({ carried: null, personal: true }),
          appendLifecycleBatch: ({ dispatches }: JournalLifecycleBatchInput) =>
            resolveDispatch(dispatches?.[0])
        },
        fence: 1,
        provider: 'claude',
        adapter: { dispatch },
        agents: {},
        failureTextContext: { agentName: 'Claude' },
        record: () => undefined,
        currentWork: () => ({ working: kind === 'follow-up' }),
        readWork: async () =>
          kind === 'follow-up'
            ? {
                working: true,
                activeTurn: { turnId: 'turn-1', item: { itemId: 'turn-item-1' } }
              }
            : { working: false, activeTurn: null },
        childWork: () => ({}),
        childWorkOpen: () => false,
        captureTurnBaseline,
        now: () => 1_000
      }

      const pending = await beginSubmissionHandover(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the handover members exercised by pre-dispatch baseline fencing are needed here.
        handoverCtx as unknown as Parameters<typeof beginSubmissionHandover>[0],
        {
          clientMessageId: `msg-${kind}`,
          origin: 'client',
          submittedAt: 1_000,
          payloadFingerprint: 'fp',
          fence: 1,
          dispatchState: 'pending',
          providerItemId: null,
          reason: null,
          resolvedAt: null
        },
        () => true,
        () => true
      )
      expect(pending).not.toBeNull()
      await pending!.run(async (resolve) => {
        await resolve()
      })

      expect(captureTurnBaseline).toHaveBeenCalledWith(
        `msg-${kind}`,
        undefined,
        kind === 'follow-up'
      )
      expect(dispatch).not.toHaveBeenCalled()
      expect(resolveDispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          clientMessageId: `msg-${kind}`,
          state: 'rejected',
          rejection: { kind: 'hostFault', neverReachedAgent: true }
        })
      )
    }
  )
})
