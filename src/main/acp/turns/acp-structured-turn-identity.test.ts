import { expect, it, vi } from 'vitest'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { AcpStructuredTurns } from './acp-structured-turns'

it('refuses cancellation of a journal turn after the provider starts the next prompt', async () => {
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
  const first = Promise.withResolvers<{ stopReason: 'end_turn' }>()
  const next = Promise.withResolvers<{ stopReason: 'end_turn' }>()
  const prompt = vi.fn(() => next.promise).mockImplementationOnce(() => first.promise)
  const cancel = vi.fn(async () => {})
  const turns = new AcpStructuredTurns({
    connection: { prompt, cancel, requestExtension: async () => ({}) },
    lane,
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    agentName: 'Antigravity',
    now: () => 3,
    settle: () => {},
    sessionLost: (error) => {
      throw error
    }
  })
  try {
    turns.dispatch({ clientMessageId: 'first', requestedAt: 1, prompt: [] }, 'cancel')
    blocked = true
    first.resolve({ stopReason: 'end_turn' })
    await turns.whenIdle()
    turns.dispatch({ clientMessageId: 'next', requestedAt: 2, prompt: [] }, 'cancel')
    expect(prompt).toHaveBeenCalledTimes(2)
    expect(lane.openTurnId).toBe('p:agy-session:prompt%3Afirst')
    expect(turns.interruptActiveTurn('p:agy-session:prompt%3Afirst')).toBe(false)
    expect(cancel).not.toHaveBeenCalled()
  } finally {
    next.resolve({ stopReason: 'end_turn' })
    await turns.whenIdle()
    lane.dispose()
  }
})
