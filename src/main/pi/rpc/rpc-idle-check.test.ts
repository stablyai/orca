import { expect, it, vi } from 'vitest'
import { PiRpcIdleCheck } from './rpc-idle-check'

it('settles a turn whose first state after agent_settled was still busy, only while current', async () => {
  vi.useFakeTimers()
  let revision = 1
  const settled: number[] = []
  let pending = 1
  const check = new PiRpcIdleCheck({
    request: async () => ({
      sessionFile: '/pi/session.jsonl',
      isCompacting: false,
      isStreaming: false,
      pendingMessageCount: pending
    }),
    current: (observed) => observed === revision,
    settled: () => settled.push(revision),
    failed: (error) => {
      throw error
    }
  })
  try {
    check.schedule(revision)
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toEqual([])
    pending = 0
    await vi.runAllTimersAsync()
    expect(settled).toEqual([1])

    pending = 1
    check.schedule(++revision)
    await vi.advanceTimersByTimeAsync(0)
    revision++
    pending = 0
    await vi.runAllTimersAsync()
    expect(settled).toEqual([1])
  } finally {
    check.dispose()
    vi.useRealTimers()
  }
})
