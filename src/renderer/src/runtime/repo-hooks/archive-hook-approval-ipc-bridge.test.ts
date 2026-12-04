import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ARCHIVE_HOOK_APPROVAL_TIMEOUT_MS } from '../../../../shared/worktree/removal/archive-hook-decision'
import type {
  ArchiveHookApproval,
  ArchiveHookApprovalRelayRequest,
  ArchiveHookApprovalRequest
} from '../../../../shared/worktree/removal/archive-hook-decision'

const answerDeferreds: {
  signal?: AbortSignal
  resolve: (value: ArchiveHookApproval) => void
}[] = []

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({ persistedUIReady: true, workspaceSessionReady: true })
  }
}))

vi.mock('./archive-hook-approval-answer', () => ({
  answerArchiveHookApproval: (
    _state: unknown,
    _request: ArchiveHookApprovalRequest,
    options?: { signal?: AbortSignal }
  ) =>
    new Promise<ArchiveHookApproval>((resolve) => {
      answerDeferreds.push({ signal: options?.signal, resolve })
    })
}))

import { registerArchiveHookApprovalIpcBridge } from './archive-hook-approval-ipc-bridge'

let requestHandler:
  | ((
      data: ArchiveHookApprovalRelayRequest & { requestId: string; inspectionToken?: string }
    ) => void)
  | undefined
let replySpy: ReturnType<typeof vi.fn>
let stopSpy: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.useFakeTimers()
  answerDeferreds.length = 0
  requestHandler = undefined
  replySpy = vi.fn()
  stopSpy = vi.fn()
  vi.stubGlobal('window', {
    api: {
      ui: {
        onArchiveHookApprovalRequest: (cb: NonNullable<typeof requestHandler>) => {
          requestHandler = cb
          return stopSpy
        },
        replyArchiveHookApproval: replySpy
      }
    }
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('aborts expired approval requests and sends zero late replies while a live successor replies once', async () => {
  const unsubs: (() => void)[] = []
  registerArchiveHookApprovalIpcBridge(unsubs)
  expect(requestHandler).toBeDefined()

  const expiredCount = 20
  for (let i = 0; i < expiredCount; i++) {
    requestHandler!({
      requestId: `expired-${i}`,
      inspectionToken: `tok-${i}`,
      worktreeId: 'repo::/tmp/wt',
      hostId: 'local'
    })
  }
  expect(answerDeferreds).toHaveLength(expiredCount)

  vi.advanceTimersByTime(ARCHIVE_HOOK_APPROVAL_TIMEOUT_MS)
  for (const entry of answerDeferreds) {
    expect(entry.signal?.aborted).toBe(true)
    entry.resolve({ decision: 'run' })
  }

  requestHandler!({
    requestId: 'live-1',
    inspectionToken: 'tok-live',
    worktreeId: 'repo::/tmp/wt',
    hostId: 'local'
  })
  const live = answerDeferreds.at(-1)!
  expect(live.signal?.aborted).toBe(false)
  live.resolve({ decision: 'run', approvedArchiveHash: 'abc' })
  await Promise.resolve()
  await Promise.resolve()

  expect(replySpy).toHaveBeenCalledTimes(1)
  expect(replySpy).toHaveBeenCalledWith({
    requestId: 'live-1',
    decision: 'run',
    approvedArchiveHash: 'abc'
  })

  // Disposing the bridge aborts in-flight requests and suppresses late replies.
  requestHandler!({
    requestId: 'disposed-1',
    worktreeId: 'repo::/tmp/wt',
    hostId: 'local'
  })
  const disposed = answerDeferreds.at(-1)!
  for (const unsub of unsubs) {
    unsub()
  }
  expect(stopSpy).toHaveBeenCalledTimes(1)
  expect(disposed.signal?.aborted).toBe(true)
  disposed.resolve({ decision: 'run' })
  await Promise.resolve()
  await Promise.resolve()
  expect(replySpy).toHaveBeenCalledTimes(1)
})
