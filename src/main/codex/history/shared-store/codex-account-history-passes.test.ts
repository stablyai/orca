import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DirectoryLinkError } from '../../../filesystem/merged-directory-link'

const mocks = vi.hoisted(() => ({
  share: vi.fn(),
  isLinkedDirectory: vi.fn(),
  recorded: new Array<string>()
}))

vi.mock('../../configuration/homes/codex-home-paths', () => ({
  getOrcaUserDataPath: () => '/orca',
  getSystemCodexHomePath: () => '/store'
}))
vi.mock('./codex-account-history-index', () => ({
  hasIncompleteHostCodexIndexHeal: () => false,
  isCodexAccountHistoryWorkStopping: () => false,
  requestHostCodexIndexHeal: () => {}
}))
vi.mock('./codex-account-history-links', () => ({
  shareCodexAccountHistory: mocks.share,
  unshareCodexAccountHistory: vi.fn()
}))
vi.mock('../../../filesystem/merged-directory-link', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isLinkedDirectory: mocks.isLinkedDirectory
}))
vi.mock('./codex-account-copies-cleanup-run', () => ({
  CodexAccountCopiesCleanupRun: class {
    stop = async (): Promise<void> => {}
    schedule = (): void => {}
  }
}))
vi.mock('../../../telemetry/codex-history-move-telemetry', () => ({
  CodexHistoryMoveReport: class {
    record = (_home: string, outcome: string): void => {
      mocks.recorded.push(outcome)
    }
    forget = (): void => {}
    report = async (): Promise<void> => {}
  }
}))

import { CodexAccountHistoryPasses } from './codex-account-history-passes'

const HOME = '/accounts/a/home'
const RETRY_MS = 5 * 60_000
const platform = process.platform

function refuseOnce(warning: unknown): void {
  mocks.share.mockImplementationOnce(async ({ onWarning }) => {
    onWarning(warning)
    return 'private'
  })
  mocks.share.mockResolvedValue('shared')
}

describe('CodexAccountHistoryPasses refused re-share', () => {
  let passes: CodexAccountHistoryPasses

  beforeEach(() => {
    vi.useFakeTimers()
    Object.defineProperty(process, 'platform', { value: 'win32' })
    mocks.share.mockReset()
    mocks.isLinkedDirectory.mockReset().mockResolvedValue(true)
    mocks.recorded.length = 0
    passes = new CodexAccountHistoryPasses({ sharedHomes: () => [HOME], wslHomeCount: () => 0 })
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform })
    vi.useRealTimers()
  })

  it('retries a history folder Windows refused while a live Codex held it open', async () => {
    refuseOnce(Object.assign(new Error('rename refused'), { code: 'EPERM' }))
    await passes.run(HOME, true)
    expect(mocks.share).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(RETRY_MS)
    await vi.waitFor(() => expect(mocks.recorded).toEqual(['refused', 'moved']))

    await vi.advanceTimersByTimeAsync(RETRY_MS * 3)
    expect(mocks.share).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['another volume', new DirectoryLinkError('cross-filesystem', 'other volume'), true],
    // Linking the lock folder needs the lock helper again; its own backoff decides instead.
    ['an unlinked lock folder', Object.assign(new Error('refused'), { code: 'EPERM' }), false]
  ])('does not retry a refusal with %s', async (_case, warning, locksLinked) => {
    mocks.isLinkedDirectory.mockResolvedValue(locksLinked)
    refuseOnce(warning)
    await passes.run(HOME, true)

    await vi.advanceTimersByTimeAsync(RETRY_MS * 3)
    expect(mocks.share).toHaveBeenCalledTimes(1)
    expect(mocks.recorded).toEqual(['refused'])
  })
})
