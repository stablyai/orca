import { expect, it, vi } from 'vitest'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { AcpStructuredTurns } from './acp-structured-turns'

it.each([
  'stale journal',
  'adopted command',
  'retry after cancel write',
  'retry after rejected write',
  'steer after sent write'
] as const)('targets the provider turn: %s', async (scenario) => {
  let blocked = false
  const lane = new AcpStructuredLane({
    sink: {
      tryAppendTransition: () =>
        blocked ? { accepted: false, reason: 'backpressure' } : { accepted: true }
    },
    sessionId: 'chat',
    providerSessionId: 'agy-session',
    agent: 'antigravity',
    agentName: 'Antigravity',
    generation: 'generation',
    dialect: ANTIGRAVITY_ACP_DIALECT,
    logger: createStructuredAgentSessionLogger(),
    onInputAccepted: (id) => turns.accept(id),
    onFailed: expect.unreachable
  })
  const first = Promise.withResolvers<{ stopReason: 'end_turn' | 'cancelled' }>()
  const next = Promise.withResolvers<{ stopReason: 'end_turn' | 'cancelled' }>()
  const prompt = vi.fn(() => next.promise).mockImplementationOnce(() => first.promise)
  const write = Promise.withResolvers<void>()
  const cancel = vi.fn(() => write.promise)
  const recycle = vi.fn()
  const turns = new AcpStructuredTurns({
    connection: { prompt, cancel, requestExtension: async () => ({}) },
    lane,
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    agentName: 'Antigravity',
    now: () => 3,
    cancelGraceMs: 100,
    onCancelTimeout: recycle,
    settle: () => {},
    sessionLost: (error) => {
      throw error
    }
  })
  try {
    if (scenario === 'adopted command') {
      turns.adoptEarlier('first', () => first.promise, 'compact:first', true)
      expect(turns.interruptActiveTurn('compact:first')).toBe(true)
      expect(cancel).toHaveBeenCalledOnce()
      return
    }
    turns.dispatch({ clientMessageId: 'first', requestedAt: 1, prompt: [] }, 'cancel')
    if (scenario === 'retry after rejected write' || scenario === 'steer after sent write') {
      vi.useFakeTimers()
      if (scenario === 'retry after rejected write') {
        cancel.mockRejectedValueOnce(new Error('Outbound queue full'))
      } else {
        cancel.mockResolvedValueOnce(undefined)
      }
      expect(turns.interruptActiveTurn('p:agy-session:prompt%3Afirst')).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      turns.dispatch({ clientMessageId: 'next', requestedAt: 2, prompt: [] }, 'cancel')
      expect(cancel).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(100)
      expect(recycle).not.toHaveBeenCalled()
      expect(prompt).toHaveBeenCalledOnce()
      first.resolve({ stopReason: 'cancelled' })
      await vi.advanceTimersByTimeAsync(0)
      expect(prompt).toHaveBeenCalledTimes(2)
      return
    }
    if (scenario === 'retry after cancel write') {
      const turnId = 'p:agy-session:prompt%3Afirst'
      expect(turns.interruptActiveTurn(turnId)).toBe(true)
      expect(turns.interruptActiveTurn(turnId)).toBe(true)
      expect(cancel).toHaveBeenCalledOnce()
      write.resolve()
      await write.promise
      expect(turns.interruptActiveTurn(turnId)).toBe(true)
      expect(cancel).toHaveBeenCalledTimes(2)
      return
    }
    blocked = true
    first.resolve({ stopReason: 'end_turn' })
    await turns.whenIdle()
    turns.dispatch({ clientMessageId: 'next', requestedAt: 2, prompt: [] }, 'cancel')
    expect(prompt).toHaveBeenCalledTimes(2)
    expect(lane.openTurnId).toBe('p:agy-session:prompt%3Afirst')
    expect(turns.interruptActiveTurn('p:agy-session:prompt%3Afirst')).toBe(false)
    expect(cancel).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
    write.resolve()
    first.resolve({ stopReason: 'end_turn' })
    next.resolve({ stopReason: 'end_turn' })
    await turns.whenIdle()
    lane.dispose()
  }
})
