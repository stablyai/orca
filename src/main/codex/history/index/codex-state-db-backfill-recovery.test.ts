import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexStateDbBackfillRead } from '../../../foreign-sqlite-readers/codex-state-db-backfill-result'

const mocks = vi.hoisted(() => ({ readWorker: vi.fn() }))
vi.mock('../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn', () => ({
  readCodexStateDbBackfillFromWorker: mocks.readWorker
}))
vi.mock('./codex-state-db-backfill-recovery-process', () => ({
  spawnCodexBackfillRecoveryProcess: () => ({ child: new EventEmitter(), supervised: false }),
  stopCodexBackfillRecoveryProcess: async () => undefined
}))

import {
  _internals as offMainInternals,
  readCodexStateDbBackfillPendingStateOffMain
} from './codex-state-db-off-main'
import {
  _internals,
  runCodexStateDbBackfillRecovery,
  startCodexStateDbBackfillRecoveryInBackground,
  stopCodexStateDbBackfillRecoveries,
  type CodexStateDbBackfillRecoverySummary
} from './codex-state-db-backfill-recovery'

const HOME = '/home/me/.codex'
const INCOMPLETE: CodexStateDbBackfillRead = {
  status: { kind: 'incomplete', stateDbPath: `${HOME}/state_5.sqlite`, status: 'running' },
  pending: 'pending'
}
const COMPLETE: CodexStateDbBackfillRead = {
  status: { kind: 'complete', stateDbPath: `${HOME}/state_5.sqlite` },
  pending: 'not-pending'
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

const COMPLETED: CodexStateDbBackfillRecoverySummary = { outcome: 'completed', spawnCount: 1 }
const coordinator = (isPending: () => Promise<boolean>, run = vi.fn(async () => COMPLETED)) => ({
  run,
  overrides: {
    isPending,
    run,
    withLock: async <T>(_home: string, _signal: AbortSignal | undefined, fn: () => Promise<T>) =>
      await fn(),
    isDistroBlocked: async () => false
  }
})

beforeEach(() => {
  mocks.readWorker.mockReset()
  _internals.resetForTests()
  offMainInternals.resetForTests()
})
afterEach(() => {
  _internals.resetForTests()
})

describe('recovery coordinator', () => {
  it('registers one recovery when two callers await the pending read together', async () => {
    const pending = deferred<boolean>()
    const { run, overrides } = coordinator(() => pending.promise)
    const first = startCodexStateDbBackfillRecoveryInBackground(HOME, overrides)
    const second = startCodexStateDbBackfillRecoveryInBackground(HOME, overrides)
    pending.resolve(true)
    await Promise.all([first, second])
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('does not register a recovery once shutdown begins during the pending read', async () => {
    const pending = deferred<boolean>()
    const { run, overrides } = coordinator(() => pending.promise)
    const started = startCodexStateDbBackfillRecoveryInBackground(HOME, overrides)
    await stopCodexStateDbBackfillRecoveries()
    pending.resolve(true)
    await expect(started).resolves.toBeNull()
    expect(run).not.toHaveBeenCalled()
  })

  it('forgets the cached pending read when recovery settles', async () => {
    mocks.readWorker.mockResolvedValue(INCOMPLETE)
    const { overrides } = coordinator(
      async () => (await readCodexStateDbBackfillPendingStateOffMain(HOME)) === 'pending'
    )
    await startCodexStateDbBackfillRecoveryInBackground(HOME, overrides)
    expect(mocks.readWorker).toHaveBeenCalledTimes(1)

    mocks.readWorker.mockResolvedValue(COMPLETE)
    await expect(readCodexStateDbBackfillPendingStateOffMain(HOME)).resolves.toBe('not-pending')
    expect(mocks.readWorker).toHaveBeenCalledTimes(2)
  })
})

describe('runCodexStateDbBackfillRecovery', () => {
  it('keeps the claimant alive when a progress read gets no worker answer', async () => {
    mocks.readWorker
      .mockResolvedValueOnce(INCOMPLETE)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(COMPLETE)
    const terminate = vi.fn(async () => undefined)
    const summary = await runCodexStateDbBackfillRecovery(HOME, new AbortController().signal, {
      sleep: async () => undefined,
      distroState: async () => 'running',
      terminate,
      now: () => 0
    })
    expect(summary).toEqual({ outcome: 'completed', spawnCount: 1 })
    expect(terminate).toHaveBeenCalledTimes(1)
    expect(mocks.readWorker).toHaveBeenCalledTimes(3)
  })

  it('stops at once on shutdown while a status read hangs', async () => {
    mocks.readWorker.mockResolvedValueOnce(INCOMPLETE).mockReturnValueOnce(new Promise(() => {}))
    const controller = new AbortController()
    const terminate = vi.fn(async () => undefined)
    const summary = runCodexStateDbBackfillRecovery(HOME, controller.signal, {
      sleep: async () => undefined,
      distroState: async () => 'running',
      terminate,
      now: () => 0
    })
    await vi.waitFor(() => expect(mocks.readWorker).toHaveBeenCalledTimes(2))
    controller.abort()
    await expect(summary).resolves.toEqual({ outcome: 'stopped', spawnCount: 1 })
    expect(terminate).toHaveBeenCalledTimes(1)
  })

  it('decides from a fresh read, not a cached one', async () => {
    mocks.readWorker.mockResolvedValueOnce(INCOMPLETE).mockResolvedValueOnce(COMPLETE)
    await readCodexStateDbBackfillPendingStateOffMain(HOME)
    const summary = await runCodexStateDbBackfillRecovery(HOME, new AbortController().signal, {
      distroState: async () => 'running'
    })
    expect(summary).toEqual({ outcome: 'already-complete', spawnCount: 0 })
  })
})
