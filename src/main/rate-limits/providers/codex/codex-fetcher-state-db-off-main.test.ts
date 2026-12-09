import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  syncStateDbRead: vi.fn(() => {
    throw new Error('the rate-limit poll must not read the Codex state DB on the main thread')
  }),
  readPendingOffMain: vi.fn(),
  startRecovery: vi.fn(),
  backendUsage: vi.fn()
}))

vi.mock('../../../codex/history/index/codex-state-db', () => ({
  isCodexStateDbBackfillPending: mocks.syncStateDbRead,
  readCodexStateDbBackfillPendingState: mocks.syncStateDbRead,
  readCodexStateDbBackfillStatus: mocks.syncStateDbRead
}))
vi.mock('../../../codex/history/index/codex-state-db-off-main', () => ({
  readCodexStateDbBackfillPendingStateOffMain: mocks.readPendingOffMain
}))
vi.mock('../../../codex/history/index/codex-state-db-backfill-recovery', () => ({
  startCodexStateDbBackfillRecoveryInBackground: mocks.startRecovery,
  hasCodexStateDbBackfillRecoveryGivenUp: () => false
}))
vi.mock('./codex-auth-presence', () => ({
  probeCodexAuthPresence: async () => 'present'
}))
vi.mock('./codex-backend-usage-client', () => ({
  fetchCodexRateLimitsViaBackend: mocks.backendUsage,
  supplementCodexUsageWindows: async (result: unknown) => result
}))
vi.mock(
  import('../../../../shared/file-content/node-bounded-file-reader'),
  async (importOriginal) => ({
    ...(await importOriginal()),
    readNodeFileWithinLimit: async () => {
      throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    }
  })
)
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', () => ({
  blockedWslDistroForPath: async () => null
}))
vi.mock('../../../worker-thread-child-process/worker-thread-child-process', () => ({
  spawnProcessOnWorkerThread: () => {
    throw new Error('this poll must not start codex app-server')
  }
}))

import { fetchCodexRateLimits } from './codex-fetcher'

const WSL_HOME = '\\\\wsl.localhost\\Ubuntu\\home\\me\\.codex'

beforeEach(() => {
  mocks.syncStateDbRead.mockClear()
  mocks.startRecovery.mockReset()
  mocks.readPendingOffMain.mockReset()
  mocks.readPendingOffMain.mockResolvedValue('pending')
  mocks.backendUsage.mockReset()
  mocks.backendUsage.mockResolvedValue({
    provider: 'codex',
    session: null,
    weekly: null,
    updatedAt: 0,
    error: 'backend unavailable',
    status: 'error'
  })
})

describe('Codex rate-limit poll on a WSL home', () => {
  it('checks the backfill off the main thread when the backend read is not ok', async () => {
    const result = await fetchCodexRateLimits({ codexHomePath: WSL_HOME })

    expect(mocks.readPendingOffMain).toHaveBeenCalledWith(WSL_HOME)
    expect(mocks.syncStateDbRead).not.toHaveBeenCalled()
    expect(mocks.startRecovery).toHaveBeenCalledWith(WSL_HOME)
    // The WSL backend answer is kept while Codex rebuilds its index.
    expect(result.error).toBe('backend unavailable')
  })

  it('does not start recovery when the poll is aborted during the pending read', async () => {
    const controller = new AbortController()
    mocks.readPendingOffMain.mockImplementation(async () => {
      controller.abort()
      return 'pending'
    })
    const result = await fetchCodexRateLimits({
      codexHomePath: WSL_HOME,
      signal: controller.signal
    })

    expect(mocks.startRecovery).not.toHaveBeenCalled()
    expect(result.error).toBe('Rate-limit fetch aborted')
  })
})
