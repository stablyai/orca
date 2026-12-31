import { expect, it, vi } from 'vitest'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { AcpStructuredTurns } from './acp-structured-turns'
const antigravityLane = (onInputAccepted = (_id: string) => {}, onAgentTurnEnded?: () => void) =>
  new AcpStructuredLane({
    sink: { tryAppendTransition: () => ({ accepted: true }) },
    sessionId: 'chat',
    providerSessionId: 'agy-session',
    agent: 'antigravity',
    agentName: 'Antigravity',
    generation: 'generation',
    dialect: ANTIGRAVITY_ACP_DIALECT,
    logger: createStructuredAgentSessionLogger(),
    onInputAccepted,
    onAgentTurnEnded,
    onFailed: expect.unreachable
  })

it('keeps held steers off a recycling child even on a late reply and withdraws them as notDelivered', async () => {
  vi.useFakeTimers()
  const lane = antigravityLane((id) => turns.accept(id))
  const first = Promise.withResolvers<{ stopReason: 'end_turn' }>()
  const prompt = vi.fn(() => first.promise)
  const settle = vi.fn()
  const onCancelTimeout = vi.fn()
  const turns = new AcpStructuredTurns({
    connection: {
      prompt,
      cancel: () => Promise.reject(new Error('broken pipe')),
      requestExtension: async () => ({})
    },
    lane,
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    agentName: 'Antigravity',
    now: () => 10,
    settle,
    sessionLost: () => expect.unreachable(),
    cancelGraceMs: 4_000,
    onCancelTimeout
  })
  try {
    turns.dispatch({ clientMessageId: 'turn-1', requestedAt: 1, prompt: [] }, 'cancel')
    turns.dispatch({ clientMessageId: 'steer-1', requestedAt: 2, prompt: [] }, 'cancel')
    await vi.advanceTimersByTimeAsync(3_999)
    expect(onCancelTimeout).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(onCancelTimeout).toHaveBeenCalledTimes(1)
    // A late reply during recycle must not dispatch held steers onto the dying child.
    first.resolve({ stopReason: 'end_turn' })
    await Promise.resolve()
    expect(prompt).toHaveBeenCalledTimes(1)
    expect(settle).not.toHaveBeenCalledWith(expect.objectContaining({ clientMessageId: 'steer-1' }))
    turns.end('closed after cancel timeout')
    expect(settle).toHaveBeenCalledWith(
      expect.objectContaining({
        clientMessageId: 'steer-1',
        state: 'rejected',
        rejection: expect.objectContaining({ kind: 'notDelivered', neverReachedAgent: true })
      })
    )
  } finally {
    vi.useRealTimers()
    first.resolve({ stopReason: 'end_turn' })
    lane.dispose()
  }
})
