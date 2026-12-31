import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GitCommandTimeoutError } from '#shared/git/commands/git-command-timeout'
import { getGitOperationCause } from '../../observability/git-operation-cause'
import { setActiveSink } from '../../observability/tracer'
import { CheckpointTimeoutTracker, WorkspaceLockMap } from './rewind-checkpoint-budget'
import type { RewindCheckpointStorage } from './rewind-checkpoint-storage'

const {
  captureGitCheckpointMock,
  warmGitCheckpointIndexMock,
  isOutsideLocalGitRepositoryMock,
  isGitCheckpointRepositoryMock,
  readRewindCheckpointFolderTargetMock,
  resolveOpenableWorkspaceMock,
  readWorkspaceClockMsMock,
  resolveCaptureRepositoryMock,
  readCaptureConfigMock,
  rmMock,
  actualFsRef,
  actualCaptureRef
} = vi.hoisted(() => ({
  captureGitCheckpointMock: vi.fn(),
  warmGitCheckpointIndexMock: vi.fn(),
  isOutsideLocalGitRepositoryMock: vi.fn(),
  isGitCheckpointRepositoryMock: vi.fn(),
  readRewindCheckpointFolderTargetMock: vi.fn(),
  resolveOpenableWorkspaceMock: vi.fn(),
  readWorkspaceClockMsMock: vi.fn(),
  resolveCaptureRepositoryMock: vi.fn(),
  readCaptureConfigMock: vi.fn(),
  rmMock: vi.fn(),
  actualFsRef: {
    rm: undefined as typeof import('node:fs/promises').rm | undefined
  },
  actualCaptureRef: {
    captureGitCheckpoint: undefined as
      | typeof import('./git/git-checkpoint-capture').captureGitCheckpoint
      | undefined
  }
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  actualFsRef.rm = actual.rm
  return {
    ...actual,
    rm: (...args: Parameters<typeof actual.rm>) => rmMock(...args)
  }
})

vi.mock('./git/git-checkpoint-cleanup', () => ({
  isLocalDirectoryAbsent: vi.fn(async () => false),
  isOutsideLocalGitRepository: isOutsideLocalGitRepositoryMock
}))

vi.mock('./git/git-checkpoint-repo-probe', () => ({
  isGitCheckpointRepository: isGitCheckpointRepositoryMock,
  isWorkspaceIgnored: vi.fn(async () => false),
  readCaptureConfig: readCaptureConfigMock,
  resolveCaptureRepository: resolveCaptureRepositoryMock,
  resolveLocalGitCommonDir: vi.fn(async () => null),
  resolveLocalGitTopLevel: vi.fn(async () => undefined)
}))

vi.mock('./git/git-checkpoint-capture', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./git/git-checkpoint-capture')>()
  actualCaptureRef.captureGitCheckpoint = actual.captureGitCheckpoint
  return {
    ...actual,
    captureGitCheckpoint: (...args: unknown[]) => captureGitCheckpointMock(...args),
    warmGitCheckpointIndex: (...args: unknown[]) => warmGitCheckpointIndexMock(...args)
  }
})

vi.mock('./rewind-checkpoint-folder-target', () => ({
  readRewindCheckpointFolderTarget: readRewindCheckpointFolderTargetMock
}))

vi.mock('./rewind-checkpoint-workspace-device', () => ({
  readWorkspaceClockMs: readWorkspaceClockMsMock,
  resolveOpenableWorkspace: resolveOpenableWorkspaceMock
}))

import { runRewindCheckpointCaptureAttempt } from './rewind-checkpoint-capture-transaction'
import { RewindCheckpointIndexWarmer } from './rewind-checkpoint-index-warmup'

const logger = { info: () => {}, warn: () => {}, error: () => {} }
const tempDirs: string[] = []

afterEach(async () => {
  setActiveSink(null)
  vi.resetAllMocks()
  for (const dir of tempDirs.splice(0)) {
    await actualFsRef.rm!(dir, { recursive: true, force: true })
  }
})

describe('rewind checkpoint cause attribution and post-exit scratch retry', () => {
  it('attributes timeout-triggered index warmup as checkpoint-warmup rather than inheriting checkpoint-capture', async () => {
    setActiveSink({ push: () => {}, flush: () => {}, close: () => {} })
    isOutsideLocalGitRepositoryMock.mockResolvedValue(false)
    isGitCheckpointRepositoryMock.mockResolvedValue(true)
    readRewindCheckpointFolderTargetMock.mockResolvedValue(null)
    resolveOpenableWorkspaceMock.mockResolvedValue({
      cwd: process.cwd(),
      gitCommonDir: null,
      linkedFolder: null
    })
    readWorkspaceClockMsMock.mockResolvedValue(1_000)

    let captureReason: string | undefined
    let warmupReason: string | undefined
    let warmupDone!: () => void
    const warmupObserved = new Promise<void>((resolve) => {
      warmupDone = resolve
    })

    captureGitCheckpointMock.mockImplementationOnce(async () => {
      captureReason = getGitOperationCause()?.reason
      throw new GitCommandTimeoutError(5_000)
    })
    warmGitCheckpointIndexMock.mockImplementationOnce(async () => {
      warmupReason = getGitOperationCause()?.reason
      warmupDone()
    })

    const timeouts = new CheckpointTimeoutTracker()
    const indexWarmer = new RewindCheckpointIndexWarmer(timeouts, logger)
    const storage: RewindCheckpointStorage = {
      readOnly: false,
      isClosed: false,
      read: async (op) => (op.kind === 'count-session' ? 0 : null) as never,
      write: async () => ({}) as never
    }
    const controller = new AbortController()

    await expect(
      runRewindCheckpointCaptureAttempt({
        storage,
        workspaceLocks: new WorkspaceLockMap(),
        logger,
        timeouts,
        indexWarmer,
        sessionId: 'session-cause-test',
        cwd: process.cwd(),
        wslDistro: null,
        checkpointRef: 'refs/orca/checkpoints/s/turn-1',
        lockKey: 'lock-1',
        now: Date.now(),
        baseRow: {
          sessionId: 'session-cause-test',
          itemId: 'item-1',
          cwd: process.cwd(),
          wslDistro: null,
          gitCommonDir: null,
          checkpointRef: 'refs/orca/checkpoints/s/turn-1',
          capturedAt: Date.now()
        },
        signal: controller.signal,
        scope: null,
        onScope: () => {},
        onScheduleExcessPrune: () => {}
      })
    ).rejects.toBeInstanceOf(GitCommandTimeoutError)

    await warmupObserved
    expect(captureReason).toBe('checkpoint-capture')
    expect(warmupReason).toBe('checkpoint-warmup')
    indexWarmer.dispose()
  })

  it('retries scratch removal after child exit even when the child exits mid-removeScratch', async () => {
    const repoDir = await mkdtemp(path.join(tmpdir(), 'orca-ckpt-retry-'))
    tempDirs.push(repoDir)
    const gitCommonDir = path.join(repoDir, '.git')
    await mkdir(path.join(gitCommonDir, 'objects'), { recursive: true })
    await writeFile(path.join(gitCommonDir, 'index'), '')

    let releaseChild!: () => void
    const childEnded = new Promise<void>((resolve) => {
      releaseChild = resolve
    })

    resolveCaptureRepositoryMock.mockResolvedValue({
      gitCommonDir,
      indexPath: path.join(gitCommonDir, 'index'),
      topLevel: repoDir,
      prefix: '',
      headExists: false,
      head: undefined
    })
    readCaptureConfigMock.mockImplementationOnce(
      async (target: { onChildTermination?: (ended: Promise<void>) => void }) => {
        target.onChildTermination?.(childEnded)
        throw new GitCommandTimeoutError(5_000)
      }
    )

    let privateObjdirSeen: string | null = null
    let failedOnce = false
    let retryRemoved!: () => void
    const retryDone = new Promise<void>((resolve) => {
      retryRemoved = resolve
    })

    const realRm = actualFsRef.rm!
    rmMock.mockImplementation(
      async (targetPath: Parameters<typeof realRm>[0], options?: Parameters<typeof realRm>[1]) => {
        const p = String(targetPath)
        if (p.includes('tmp_objdir-orca-checkpoint-')) {
          privateObjdirSeen = p
          if (!failedOnce) {
            failedOnce = true
            // Child finishes exiting during the first rm attempt, clearing pendingChildExits before rm throws.
            releaseChild()
            await childEnded
            await Promise.resolve()
            const busy: NodeJS.ErrnoException = Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
            throw busy
          }
          await realRm(targetPath, options)
          retryRemoved()
          return
        }
        await realRm(targetPath, options)
      }
    )

    const callerObserved: Promise<void>[] = []
    await expect(
      actualCaptureRef.captureGitCheckpoint!(
        {
          cwd: repoDir,
          timeoutMs: 5_000,
          onChildTermination: (ended) => {
            callerObserved.push(ended)
          }
        },
        'refs/orca/checkpoints/s/turn-ebusy',
        { differsFromHead: true }
      )
    ).rejects.toBeInstanceOf(GitCommandTimeoutError)

    await retryDone
    expect(callerObserved).toEqual([childEnded])
    expect(privateObjdirSeen).not.toBeNull()
    expect(existsSync(privateObjdirSeen!)).toBe(false)
  })
})
