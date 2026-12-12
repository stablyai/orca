import { describe, expect, it } from 'vitest'
import { resolveRuntimeMethodTimeoutMs } from './runtime-request-timeout'
import { RuntimeClientError } from './types'

const workerStartTimeout = (params: Record<string, unknown>) =>
  resolveRuntimeMethodTimeoutMs('orchestration.workerStart', params, 0)

describe('the worker-start transport timeout', () => {
  it("waits out a new worktree's Setup budget before the agent's, plus grace", () => {
    expect(workerStartTimeout({ worktree: 'new-child' })).toBe(290_000)
    expect(
      workerStartTimeout({ worktree: 'new-top-level', setupTimeoutMs: 30_000, timeoutMs: 20_000 })
    ).toBe(100_000)
  })

  it('keeps a --timeout-ms past the Setup default as the Setup budget when --setup-timeout-ms is omitted', () => {
    expect(workerStartTimeout({ worktree: 'new-child', timeoutMs: 240_000 })).toBe(530_000)
  })

  it('adds no Setup budget when the start runs no Setup', () => {
    expect(workerStartTimeout({ worktree: 'new-child', setup: 'skip' })).toBe(110_000)
    expect(workerStartTimeout({ worktree: 'current' })).toBe(110_000)
  })

  it('refuses budgets whose sum overflows the timer limit though each fits alone', () => {
    expect(() => workerStartTimeout({ worktree: 'new-child', timeoutMs: 1_100_000_000 })).toThrow(
      RuntimeClientError
    )
    expect(workerStartTimeout({ worktree: 'current', timeoutMs: 1_100_000_000 })).toBe(
      1_100_050_000
    )
  })
})
