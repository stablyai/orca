import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexStateDbBackfillRead } from '../../../foreign-sqlite-readers/codex-state-db-backfill-result'
import {
  _internals,
  forgetCodexStateDbBackfillRead,
  readCodexStateDbBackfillOffMain,
  readCodexStateDbBackfillPendingStateOffMain,
  readCodexStateDbBackfillStatusOffMain
} from './codex-state-db-off-main'

const WSL_HOME = '\\\\wsl.localhost\\Ubuntu\\home\\me\\.codex'
const PENDING: CodexStateDbBackfillRead = {
  status: {
    kind: 'incomplete',
    stateDbPath: `${WSL_HOME}\\state_5.sqlite`,
    status: 'running'
  },
  pending: 'pending'
}

let now = 1_000
let blocked = false
type WorkerRequest = { codexHomePath: string; sqliteHomeEnv: string | null; countSessions: boolean }
const readWorker =
  vi.fn<(request: WorkerRequest, generation: number) => Promise<CodexStateDbBackfillRead | null>>()

beforeEach(() => {
  now = 1_000
  blocked = false
  readWorker.mockReset()
  readWorker.mockResolvedValue(PENDING)
  _internals.setDependenciesForTests({
    readWorker,
    isDistroBlocked: async () => blocked,
    now: () => now
  })
})

afterEach(() => {
  _internals.resetForTests()
  vi.unstubAllEnvs()
})

describe('readCodexStateDbBackfillPendingStateOffMain', () => {
  it('reads a WSL home on the worker, passing main’s CODEX_SQLITE_HOME', async () => {
    vi.stubEnv('CODEX_SQLITE_HOME', '/srv/codex-sqlite')
    await expect(readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)).resolves.toBe('pending')
    expect(readWorker).toHaveBeenCalledWith(
      { codexHomePath: WSL_HOME, sqliteHomeEnv: '/srv/codex-sqlite', countSessions: true },
      0
    )
  })

  it('shares one in-flight read and reuses it within the TTL', async () => {
    let release!: (read: CodexStateDbBackfillRead) => void
    readWorker.mockReturnValueOnce(new Promise((resolve) => (release = resolve)))
    const first = readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)
    const second = readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)
    await vi.waitFor(() => expect(readWorker).toHaveBeenCalledTimes(1))
    release(PENDING)
    await expect(Promise.all([first, second])).resolves.toEqual(['pending', 'pending'])

    now += 59_000
    await readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)
    expect(readWorker).toHaveBeenCalledTimes(1)

    now += 2_000
    await readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)
    expect(readWorker).toHaveBeenCalledTimes(2)
  })

  it('reads again once recovery forgets the home', async () => {
    await readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)
    forgetCodexStateDbBackfillRead(WSL_HOME)
    readWorker.mockResolvedValueOnce({
      status: { kind: 'complete', stateDbPath: 'x' },
      pending: 'not-pending'
    })
    await expect(readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)).resolves.toBe('not-pending')
    expect(readWorker).toHaveBeenCalledTimes(2)
  })

  it('does not join a read started before a forget, even in the reader lane', async () => {
    // The lane dedupes by request and generation, like ForeignSqliteReaderClient.
    const lane = new Map<string, Promise<CodexStateDbBackfillRead | null>>()
    let releaseStale!: (read: CodexStateDbBackfillRead) => void
    readWorker.mockImplementation((request, generation) => {
      const key = JSON.stringify([request, generation])
      const existing = lane.get(key)
      if (existing) {
        return existing
      }
      const read: Promise<CodexStateDbBackfillRead | null> =
        lane.size === 0
          ? new Promise((resolve) => (releaseStale = resolve))
          : Promise.resolve({
              status: { kind: 'complete', stateDbPath: 'x' },
              pending: 'not-pending'
            })
      lane.set(key, read)
      return read
    })
    const stale = readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)
    await vi.waitFor(() => expect(readWorker).toHaveBeenCalledTimes(1))
    forgetCodexStateDbBackfillRead(WSL_HOME)

    const fresh = readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)
    releaseStale(PENDING)
    await expect(fresh).resolves.toBe('not-pending')
    await expect(stale).resolves.toBe('pending')
    // The stale answer is not cached over the fresh one.
    await expect(readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)).resolves.toBe('not-pending')
  })

  it('a fresh read skips the cache', async () => {
    await readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)
    await readCodexStateDbBackfillOffMain(WSL_HOME, { fresh: true })
    expect(readWorker).toHaveBeenCalledTimes(2)
  })

  it('never touches a stopped distro, answers unknown, and does not cache that', async () => {
    blocked = true
    await expect(readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)).resolves.toBe('unreadable')
    expect(readWorker).not.toHaveBeenCalled()

    blocked = false
    await expect(readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)).resolves.toBe('pending')
    expect(readWorker).toHaveBeenCalledTimes(1)
  })

  it('never caches a read the worker did not answer', async () => {
    readWorker.mockResolvedValueOnce(null)
    await expect(readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)).resolves.toBe('unreadable')
    await expect(readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)).resolves.toBe('pending')
    expect(readWorker).toHaveBeenCalledTimes(2)
  })

  it('treats a worker answer without a session count as unknown', async () => {
    readWorker.mockResolvedValueOnce({
      status: { kind: 'missing' },
      pending: null
    })
    await expect(readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)).resolves.toBe('unreadable')
  })

  it('reads host homes on the worker too, with no distro gate', async () => {
    blocked = true
    await expect(readCodexStateDbBackfillPendingStateOffMain('/Users/me/.codex')).resolves.toBe(
      'pending'
    )
    expect(readWorker).toHaveBeenCalledWith(
      { codexHomePath: '/Users/me/.codex', sqliteHomeEnv: null, countSessions: true },
      0
    )
  })
})

describe('readCodexStateDbBackfillStatusOffMain', () => {
  it('stops waiting on a pending status read once aborted', async () => {
    readWorker.mockReturnValueOnce(new Promise(() => {}))
    const controller = new AbortController()
    const read = readCodexStateDbBackfillStatusOffMain(WSL_HOME, controller.signal)
    controller.abort()
    await expect(read).resolves.toEqual({ kind: 'no-answer' })
  })

  it('reports a worker that did not answer as no-answer, not unreadable', async () => {
    readWorker.mockResolvedValueOnce(null)
    await expect(readCodexStateDbBackfillStatusOffMain(WSL_HOME)).resolves.toEqual({
      kind: 'no-answer'
    })
  })

  it('reads fresh status on the worker without counting sessions or caching', async () => {
    await readCodexStateDbBackfillStatusOffMain(WSL_HOME)
    await readCodexStateDbBackfillStatusOffMain(WSL_HOME)
    expect(readWorker).toHaveBeenCalledTimes(2)
    expect(readWorker).toHaveBeenLastCalledWith(
      { codexHomePath: WSL_HOME, sqliteHomeEnv: null, countSessions: false },
      0
    )
  })
})
