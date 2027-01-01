import { expect, it, vi } from 'vitest'
import { clearChatMoveRun, runChatMove, subscribeChatMoveRuns } from './chat-move-runs'

vi.mock('./status/structured-agent-session-status-feed', () => ({
  getStructuredAgentSessionStatusFeed: () => ({ getSnapshot: () => new Map() })
}))
vi.mock('../rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: async (
    _target: unknown,
    _method: string,
    _params: unknown,
    events: { onClose: () => void }
  ) => {
    events.onClose()
    return { unsubscribe: () => {} }
  }
}))

it.each([10, 100])('only wakes the moving chat among %i rows', async (count) => {
  const calls = Array<number>(count).fill(0)
  const dispose = calls.map((_, index) =>
    subscribeChatMoveRuns(() => {
      calls[index]++
    }, String(index))
  )
  try {
    await runChatMove({
      sessionId: '0',
      action: 'start',
      from: null,
      to: 'studio',
      sourceLabel: 'Laptop',
      targetLabel: 'Studio'
    })
    expect(calls[0]).toBe(2)
    expect(calls.slice(1).reduce((sum, n) => sum + n, 0)).toBe(0)
  } finally {
    dispose.forEach((stop) => stop())
    clearChatMoveRun('0')
  }
})
