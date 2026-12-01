import { describe, expect, it, vi } from 'vitest'
import { ClaudeKeptAgentQuery, MAX_KEPT_PENDING_CONTROL_REQUESTS } from './claude-kept-agent-query'
import {
  ClaudeControlRequestTimeoutError,
  createClaudeControlSurface
} from '../sdk-transport/claude-agent-sdk-control-requests'

function readWrittenRequestId(line: string): string | null {
  const parsed: unknown = JSON.parse(line)
  if (typeof parsed !== 'object' || parsed === null || !('request_id' in parsed)) {
    return null
  }
  return typeof parsed.request_id === 'string' ? parsed.request_id : null
}

describe('ClaudeKeptAgentQuery bounded control waiter lifetime', () => {
  it('releases unanswered control waiters on deadline across N and 10N Ask->Auto cycles and preserves late mode observation', async () => {
    vi.useFakeTimers()
    try {
      const written: string[] = []
      const keptQuery = new ClaudeKeptAgentQuery(async (line) => {
        written.push(line)
      }, {})
      const controls = createClaudeControlSurface(keptQuery)

      const runCycles = async (cycles: number): Promise<void> => {
        for (let i = 0; i < cycles; i += 1) {
          const ask = controls.setPermissionMode('default', { timeoutMs: 25 })
          const auto = controls.setPermissionMode('auto', { timeoutMs: 25 })
          const settled = Promise.allSettled([ask, auto])
          await vi.advanceTimersByTimeAsync(25)
          const results = await settled
          expect(results[0].status).toBe('rejected')
          expect(results[1].status).toBe('rejected')
          if (results[0].status === 'rejected') {
            expect(results[0].reason).toBeInstanceOf(ClaudeControlRequestTimeoutError)
          }
          expect(keptQuery.pendingRequestCount).toBe(0)
        }
      }

      await runCycles(10)
      expect(keptQuery.pendingRequestCount).toBe(0)

      await runCycles(100)
      expect(keptQuery.pendingRequestCount).toBe(0)

      const requestId = readWrittenRequestId(written[0] ?? '{}')
      expect(requestId).toBeTruthy()
      expect(
        keptQuery.observe({
          type: 'control_response',
          response: { request_id: requestId, subtype: 'success' }
        })
      ).toBe(true)

      expect(
        keptQuery.observe({
          type: 'system',
          subtype: 'status',
          permissionMode: 'auto'
        })
      ).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('releases a waiter immediately when the caller AbortSignal aborts and caps concurrent unanswered bursts', async () => {
    const keptQuery = new ClaudeKeptAgentQuery(async () => {}, {})
    const controls = createClaudeControlSurface(keptQuery)

    const abortController = new AbortController()
    const pending = controls.setPermissionMode('auto', {
      timeoutMs: 30_000,
      signal: abortController.signal
    })
    await Promise.resolve()
    expect(keptQuery.pendingRequestCount).toBe(1)

    abortController.abort(new Error('caller cancelled'))
    await expect(pending).rejects.toThrow('caller cancelled')
    expect(keptQuery.pendingRequestCount).toBe(0)

    const burst: Promise<unknown>[] = []
    for (let i = 0; i < MAX_KEPT_PENDING_CONTROL_REQUESTS + 20; i += 1) {
      burst.push(
        controls.setPermissionMode('auto', { timeoutMs: 30_000 }).catch((error: unknown) => error)
      )
    }
    await Promise.resolve()
    expect(keptQuery.pendingRequestCount).toBeLessThanOrEqual(MAX_KEPT_PENDING_CONTROL_REQUESTS)
    expect(await burst[0]).toBeInstanceOf(ClaudeControlRequestTimeoutError)

    keptQuery.close()
    await Promise.all(burst)
    expect(keptQuery.pendingRequestCount).toBe(0)
  })
})
