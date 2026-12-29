import { afterEach, describe, expect, it, vi } from 'vitest'
import { callRuntimeResultWithOwner } from './web-runtime-calls'

const ports = vi.hoisted(() => ({
  clientCall: vi.fn(),
  environment: { id: 'timeout-test' }
}))

vi.mock('./web-runtime-session', () => ({
  requireActiveEnvironment: () => ports.environment,
  getClientForEnvironment: () => ({ call: ports.clientCall }),
  manuallyDisconnectedEnvironmentIds: new Set<string>(),
  runtimeCallQueuePool: { enqueue: (_id: string, _method: string, run: () => unknown) => run() },
  updateEnvironmentFromResponse: () => {},
  resolveEnvironment: () => ports.environment,
  observeWebRuntimeStatus: () => {},
  manuallyDisconnectedResponse: () => ({ ok: false })
}))

afterEach(() => {
  vi.useRealTimers()
  ports.clientCall.mockReset()
})

describe('slow worktree create response timeout', () => {
  it('does not time out a stalled connection, then times out a slow response after dispatch', async () => {
    vi.useFakeTimers()
    let startReplyWait: (() => void) | undefined
    ports.clientCall.mockImplementation(
      (_method, _params, options) =>
        new Promise((_resolve, reject) => {
          startReplyWait = () => {
            setTimeout(() => reject(new Error('response timeout')), options.responseTimeoutMs)
          }
        })
    )

    let settled = false
    const pending = callRuntimeResultWithOwner<{ worktree: { id: string } }>(
      'worktree.create',
      {},
      undefined,
      600_000
    ).finally(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(601_000)
    expect(settled).toBe(false)
    expect(startReplyWait).toBeDefined()

    const responseTimeout = expect(pending).rejects.toThrow('response timeout')
    startReplyWait?.()
    await vi.advanceTimersByTimeAsync(600_000)
    await responseTimeout
    expect(ports.clientCall.mock.calls[0]?.[2]).toMatchObject({
      timeoutMs: undefined,
      responseTimeoutMs: 600_000
    })
  })
})
