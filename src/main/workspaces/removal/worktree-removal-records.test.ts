import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as sidecarSnapshot from '../../filesystem/sidecar-snapshot-file'
import {
  readWorktreeRemovalRecords,
  worktreeRemovalRecordsFile,
  type WorktreeRemovalRecord
} from './worktree-removal-records'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals,
  persistWorktreeRemovalRecords,
  recordedWorktreeRemovals,
  recordWorktreeRemoval,
  recordWorktreeTrashPath,
  setWorktreeRemovalRecordsDirectory
} from './worktree-removal-table'

function makeRecord(
  index: number,
  overrides: Partial<WorktreeRemovalRecord> = {}
): WorktreeRemovalRecord {
  return {
    worktreeId: `repo::wt-${index}`,
    repoId: 'repo',
    repoPath: '/repo',
    worktreePath: `/ws/wt-${index}`,
    branch: `branch-${index}`,
    head: '0'.repeat(40),
    deleteBranch: false,
    force: true,
    requestedAt: index,
    ...overrides
  }
}

function createDeferred<T = void>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('worktree removal records group-commit persistence', () => {
  const createdDirs: string[] = []

  afterEach(async () => {
    await closeWorktreeRemovalRecords()
    setWorktreeRemovalRecordsDirectory(null)
    pendingWorktreeRemovals.clear()
    failedWorktreeRemovals.clear()
    vi.restoreAllMocks()
    for (const dir of createdDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('does not resolve a durability-awaiting caller from a write that started before its change', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-removal-gc-order-'))
    createdDirs.push(dir)
    setWorktreeRemovalRecordsDirectory(dir)

    const realWrite = sidecarSnapshot.writeSidecarSnapshot
    const write1Started = createDeferred()
    const write1Gate = createDeferred()
    const write2Started = createDeferred()
    const write2Gate = createDeferred()
    let writeCount = 0

    vi.spyOn(sidecarSnapshot, 'writeSidecarSnapshot').mockImplementation(async (file, payload) => {
      writeCount += 1
      if (writeCount === 1) {
        write1Started.resolve()
        await write1Gate.promise
      } else if (writeCount === 2) {
        write2Started.resolve()
        await write2Gate.promise
      }
      return realWrite(file, payload)
    })

    const first = makeRecord(1)
    const second = makeRecord(2)
    pendingWorktreeRemovals.set(first.worktreeId, first)

    let firstDone = false
    const firstPromise = recordWorktreeRemoval(first).then(() => {
      firstDone = true
    })

    await write1Started.promise

    // Second admission arrives after Write #1 already started.
    pendingWorktreeRemovals.set(second.worktreeId, second)
    let secondDone = false
    const secondPromise = recordWorktreeRemoval(second).then(() => {
      secondDone = true
    })

    write1Gate.resolve()
    await firstPromise
    await write2Started.promise

    expect(firstDone).toBe(true)
    expect(secondDone).toBe(false)
    expect(recordedWorktreeRemovals.has(first)).toBe(true)
    expect(recordedWorktreeRemovals.has(second)).toBe(false)

    write2Gate.resolve()
    await secondPromise

    expect(secondDone).toBe(true)
    expect(recordedWorktreeRemovals.has(second)).toBe(true)
    expect(writeCount).toBe(2)

    const loaded = await readWorktreeRemovalRecords(dir)
    expect(loaded.map((r) => r.worktreeId).sort()).toEqual(['repo::wt-1', 'repo::wt-2'])
  })

  it('rejects every durable awaiter in a failed round and retries on the next write', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-removal-gc-fail-'))
    createdDirs.push(dir)
    setWorktreeRemovalRecordsDirectory(dir)

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const realWrite = sidecarSnapshot.writeSidecarSnapshot
    const existingFailed = makeRecord(0, { failure: { message: 'locked', failedAt: 1 } })
    failedWorktreeRemovals.set(existingFailed.worktreeId, existingFailed)
    await persistWorktreeRemovalRecords()

    const retryRecord = makeRecord(0)
    const freshRecord = makeRecord(1)
    const extraFailed = makeRecord(2, { failure: { message: 'busy', failedAt: 2 } })
    pendingWorktreeRemovals.set(retryRecord.worktreeId, retryRecord)
    pendingWorktreeRemovals.set(freshRecord.worktreeId, freshRecord)
    failedWorktreeRemovals.set(extraFailed.worktreeId, extraFailed)

    let failNext = true
    const writeSpy = vi
      .spyOn(sidecarSnapshot, 'writeSidecarSnapshot')
      .mockImplementation(async (file, payload) => {
        if (failNext) {
          failNext = false
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
        }
        return realWrite(file, payload)
      })

    const [retryResult, freshResult, bestEffortResult] = await Promise.allSettled([
      recordWorktreeRemoval(retryRecord),
      recordWorktreeRemoval(freshRecord),
      persistWorktreeRemovalRecords()
    ])

    expect(retryResult.status).toBe('rejected')
    expect(freshResult.status).toBe('rejected')
    expect(bestEffortResult.status).toBe('fulfilled')
    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(recordedWorktreeRemovals.has(retryRecord)).toBe(false)
    expect(recordedWorktreeRemovals.has(freshRecord)).toBe(false)
    expect(failedWorktreeRemovals.has(existingFailed.worktreeId)).toBe(true)

    // Best-effort table change (extraFailed) was not lost: the next write retries and persists it.
    await persistWorktreeRemovalRecords()
    expect(writeSpy).toHaveBeenCalledTimes(2)

    const loaded = await readWorktreeRemovalRecords(dir)
    expect(loaded.map((r) => r.worktreeId).sort()).toEqual(['repo::wt-0', 'repo::wt-2'])
    expect(loaded.find((r) => r.worktreeId === 'repo::wt-0')?.failure?.message).toBe('locked')
  })

  it('skips disk writes when nothing changed since the last successful write', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-removal-gc-noop-'))
    createdDirs.push(dir)
    setWorktreeRemovalRecordsDirectory(dir)

    const writeSpy = vi.spyOn(sidecarSnapshot, 'writeSidecarSnapshot')

    const record = makeRecord(1)
    pendingWorktreeRemovals.set(record.worktreeId, record)
    await recordWorktreeRemoval(record)
    expect(writeSpy).toHaveBeenCalledTimes(1)

    await persistWorktreeRemovalRecords()
    expect(writeSpy).toHaveBeenCalledTimes(1)

    const trashPath = '/ws/.orca-trash-11111111-2222-4333-8444-555555555555'
    await recordWorktreeTrashPath(record.worktreeId, trashPath)
    expect(writeSpy).toHaveBeenCalledTimes(2)

    // Repeating the same trash path or calling persist with no mutation performs no write.
    await recordWorktreeTrashPath(record.worktreeId, trashPath)
    await persistWorktreeRemovalRecords()
    expect(writeSpy).toHaveBeenCalledTimes(2)
  })

  it('excludes unrelated unaccepted reservations and drains queued batches on close', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-removal-gc-close-'))
    createdDirs.push(dir)
    setWorktreeRemovalRecordsDirectory(dir)

    const realWrite = sidecarSnapshot.writeSidecarSnapshot
    const write1Started = createDeferred()
    const write1Gate = createDeferred()
    let writeCount = 0

    vi.spyOn(sidecarSnapshot, 'writeSidecarSnapshot').mockImplementation(async (file, payload) => {
      writeCount += 1
      if (writeCount === 1) {
        write1Started.resolve()
        await write1Gate.promise
      }
      return realWrite(file, payload)
    })

    const accepted = makeRecord(1)
    const unaccepted = makeRecord(2)
    const queued = makeRecord(3)
    pendingWorktreeRemovals.set(accepted.worktreeId, accepted)
    pendingWorktreeRemovals.set(unaccepted.worktreeId, unaccepted)

    const firstPromise = recordWorktreeRemoval(accepted)
    await write1Started.promise

    // Queue a second batch while Write #1 is in flight, then close immediately.
    pendingWorktreeRemovals.set(queued.worktreeId, queued)
    const secondPromise = recordWorktreeRemoval(queued)
    const closePromise = closeWorktreeRemovalRecords()

    write1Gate.resolve()
    await Promise.all([firstPromise, secondPromise, closePromise])

    const loaded = await readWorktreeRemovalRecords(dir)
    expect(loaded.map((r) => r.worktreeId).sort()).toEqual(['repo::wt-1', 'repo::wt-3'])
  })

  it('matches caller results to disk state when the directory session resets mid-write', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-removal-gc-reset-'))
    createdDirs.push(dir)
    setWorktreeRemovalRecordsDirectory(dir)

    const realWrite = sidecarSnapshot.writeSidecarSnapshot
    const writeStarted = createDeferred()
    const writeGate = createDeferred()

    vi.spyOn(sidecarSnapshot, 'writeSidecarSnapshot').mockImplementationOnce(
      async (file, payload) => {
        writeStarted.resolve()
        await writeGate.promise
        return realWrite(file, payload)
      }
    )

    const publishedRecord = makeRecord(1)
    const unpublishedRecord = makeRecord(2)
    pendingWorktreeRemovals.set(publishedRecord.worktreeId, publishedRecord)
    const publishedPromise = recordWorktreeRemoval(publishedRecord)
    await writeStarted.promise

    // Queue a second admission while Write #1 is in flight; reset abandons it before any write.
    pendingWorktreeRemovals.set(unpublishedRecord.worktreeId, unpublishedRecord)
    const unpublishedPromise = recordWorktreeRemoval(unpublishedRecord)

    setWorktreeRemovalRecordsDirectory(dir)
    await expect(unpublishedPromise).rejects.toThrow('Could not start deletion')

    writeGate.resolve()
    await expect(publishedPromise).resolves.toBeUndefined()

    expect(recordedWorktreeRemovals.has(publishedRecord)).toBe(true)
    expect(recordedWorktreeRemovals.has(unpublishedRecord)).toBe(false)

    const loaded = await readWorktreeRemovalRecords(dir)
    expect(loaded.map((r) => r.worktreeId)).toEqual(['repo::wt-1'])

    // A subsequent checkpoint keeps the published record on disk instead of erasing it.
    const trashPath = '/ws/.orca-trash-11111111-2222-4333-8444-555555555555'
    await recordWorktreeTrashPath(publishedRecord.worktreeId, trashPath)
    const loadedAfterTrash = await readWorktreeRemovalRecords(dir)
    expect(loadedAfterTrash.map((r) => r.worktreeId)).toEqual(['repo::wt-1'])
    expect(loadedAfterTrash[0]?.trashPath).toBe(trashPath)
  })

  it('drops malformed optional origin without losing the pending removal record', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-removal-origin-parse-'))
    createdDirs.push(dir)
    const validOrigin = {
      client: 'cleanup-runner',
      deviceId: '0123456789abcdef',
      runId: '11111111-2222-4333-8444-555555555555'
    } as const
    await writeFile(
      worktreeRemovalRecordsFile(dir),
      JSON.stringify({
        version: 1,
        removals: [
          { ...makeRecord(1), origin: validOrigin },
          { ...makeRecord(2), origin: { client: 'not-a-client', deviceId: '0123456789abcdef' } },
          { ...makeRecord(3), origin: { client: 'mobile', deviceId: 'Bearer secret-token' } },
          { ...makeRecord(4), origin: { client: 'cleanup-runner', runId: 'not-a-uuid' } },
          { ...makeRecord(5), origin: 'corrupt' }
        ]
      })
    )
    const loaded = await readWorktreeRemovalRecords(dir)
    expect(loaded.map((r) => r.worktreeId)).toEqual([
      'repo::wt-1',
      'repo::wt-2',
      'repo::wt-3',
      'repo::wt-4',
      'repo::wt-5'
    ])
    expect(loaded[0]?.origin).toEqual(validOrigin)
    expect(loaded.slice(1).map((r) => r.origin)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined
    ])
  })
})
