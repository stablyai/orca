import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexStateDbBackfillRead } from '../../../foreign-sqlite-readers/codex-state-db-backfill-result'
import {
  _internals,
  forgetCodexStateDbBackfillRead,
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
const readWorker =
  vi.fn<(home: string, env: string | null, count: boolean) => Promise<CodexStateDbBackfillRead>>()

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
    expect(readWorker).toHaveBeenCalledWith(WSL_HOME, '/srv/codex-sqlite', true)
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

  it('never touches a stopped distro, answers unknown, and does not cache that', async () => {
    blocked = true
    await expect(readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)).resolves.toBe('unreadable')
    expect(readWorker).not.toHaveBeenCalled()

    blocked = false
    await expect(readCodexStateDbBackfillPendingStateOffMain(WSL_HOME)).resolves.toBe('pending')
    expect(readWorker).toHaveBeenCalledTimes(1)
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
    expect(readWorker).toHaveBeenCalledWith('/Users/me/.codex', null, true)
  })
})

describe('readCodexStateDbBackfillStatusOffMain', () => {
  it('reads fresh status on the worker without counting sessions or caching', async () => {
    await readCodexStateDbBackfillStatusOffMain(WSL_HOME)
    await readCodexStateDbBackfillStatusOffMain(WSL_HOME)
    expect(readWorker).toHaveBeenCalledTimes(2)
    expect(readWorker).toHaveBeenLastCalledWith(WSL_HOME, null, false)
  })
})
