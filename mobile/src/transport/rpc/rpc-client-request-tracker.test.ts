import { expect, it, vi } from 'vitest'
import { RpcClientConnectionState } from './rpc-client-connection-state'
import { RpcClientRequestTracker } from './rpc-client-request-tracker'

function trackerOverState() {
  const state = new RpcClientConnectionState({
    endpoint: 'wss://example.test',
    getReconnectAttempt: () => 1,
    isClosed: () => false
  })
  const sent: string[] = []
  const tracker = new RpcClientRequestTracker({
    nextId: () => String(sent.length + 1),
    getState: () => state.get(),
    waitForConnected: (timeoutMs) => state.waitForConnected(timeoutMs),
    sendFrame: (frame) => sent.push(frame.method) > 0
  })
  return { state, sent, tracker }
}

// Slot exhaustion: with no caller timeoutMs, a request parked on the connect wait held one of the
// bridge's desktop slots for as long as the phone stayed disconnected, so repeated page reads filled
// all 60 and every later call was refused. The wait must share the post-connect default bound.
it('bounds the pre-connect wait with the default when the caller passes no timeoutMs', async () => {
  vi.useFakeTimers()
  try {
    const { state, sent, tracker } = trackerOverState()
    const outcomes = Promise.all([
      tracker.sendRequest('workspace.list').catch((error: Error) => error.message),
      tracker.sendRequest('workspace.list', {}).catch((error: Error) => error.message)
    ])
    await vi.advanceTimersByTimeAsync(31_000)
    state.publish('connected')
    const results = await outcomes
    // Both calls fail on the bounded connect wait; the post-connect 30s budget never starts.
    expect(results[0]).toMatch(/Timed out while connecting/)
    expect(results[1]).toMatch(/Timed out while connecting/)
    expect(sent).toEqual([])
  } finally {
    vi.useRealTimers()
  }
})

it('still waits past the default when the caller passes a longer timeoutMs', async () => {
  vi.useFakeTimers()
  try {
    const { state, sent, tracker } = trackerOverState()
    const outcome = tracker.sendRequest('workspace.list', {}, { timeoutMs: 60_000 })
    await vi.advanceTimersByTimeAsync(31_000)
    // Still connected-pending past the old default: only the caller's bound applies.
    expect(sent).toEqual([])
    state.publish('connected')
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual(['workspace.list'])
    expect(tracker.resolve({ id: '1', ok: true, result: null })).toBe(true)
    expect((await outcome).ok).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})
