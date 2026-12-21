import { expect, it, vi } from 'vitest'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { ACP_EXTENSION_SESSION_STEERING } from '../acp-dialects/acp-steering-dialect'
import { OMP_ACP_DIALECT } from '../acp-dialects/omp-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { acpSessionNotRestoredRow } from '../session/start/acp-session-reopen-failure'
import { AcpStructuredTurns } from './acp-structured-turns'

it('injects mail into an adopted prompt turn that a kept agent carries on after restart', async () => {
  const lane = new AcpStructuredLane({
    sink: { tryAppendTransition: () => ({ accepted: true }) },
    sessionId: 'chat',
    providerSessionId: 'omp-session',
    agent: 'omp',
    agentName: 'OMP',
    generation: 'generation',
    dialect: OMP_ACP_DIALECT,
    logger: createStructuredAgentSessionLogger(),
    onInputAccepted: (id) => turns.accept(id),
    onFailed: (reason) => {
      throw new Error(reason)
    }
  })
  const earlier = Promise.withResolvers<{ stopReason: 'end_turn' }>()
  const prompt = vi.fn(() => earlier.promise)
  const cancel = vi.fn(async () => {})
  const requestExtension = vi.fn(async () => ({ outcome: 'injected' }))
  const settle = vi.fn()
  const turns = new AcpStructuredTurns({
    connection: { prompt, cancel, requestExtension },
    lane,
    steering: { sessionId: 'omp-session', protocol: ACP_EXTENSION_SESSION_STEERING },
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    agentName: 'OMP',
    now: () => 5,
    settle,
    sessionLost: (error) => {
      throw error
    }
  })
  try {
    turns.adoptEarlier('work', () => earlier.promise, undefined, true)
    expect(lane.promptTurnIdentity('work')).not.toBeNull()
    const text = 'New mail mid-turn'
    turns.dispatch(
      { clientMessageId: 'mail', requestedAt: 6, prompt: [{ type: 'text', text }] },
      'mail'
    )
    await vi.waitFor(() =>
      expect(settle).toHaveBeenCalledWith(
        expect.objectContaining({
          clientMessageId: 'mail',
          answeredInTurn: { via: 'steer', turn: lane.promptTurnIdentity('work') }
        })
      )
    )
    expect(requestExtension).toHaveBeenCalledExactlyOnceWith('_session/steering', {
      sessionId: 'omp-session',
      prompt: [{ type: 'text', text }]
    })
    expect(cancel).not.toHaveBeenCalled()
    expect(prompt).not.toHaveBeenCalled()
  } finally {
    earlier.resolve({ stopReason: 'end_turn' })
    await earlier.promise
    lane.dispose()
  }
})

it('adopts a saved prompt turn once journal backpressure drains so mail still injects', async () => {
  let blocked = true
  const lane = new AcpStructuredLane({
    sink: {
      tryAppendTransition: () =>
        blocked ? { accepted: false, reason: 'backpressure' } : { accepted: true }
    },
    sessionId: 'chat',
    providerSessionId: 'omp-session',
    agent: 'omp',
    agentName: 'OMP',
    generation: 'generation',
    dialect: OMP_ACP_DIALECT,
    logger: createStructuredAgentSessionLogger(),
    onInputAccepted: (id) => turns.accept(id),
    onFailed: (reason) => {
      throw new Error(reason)
    }
  })
  const earlier = Promise.withResolvers<{ stopReason: 'end_turn' }>()
  const prompt = vi.fn(() => earlier.promise)
  const cancel = vi.fn(async () => {})
  const requestExtension = vi.fn(async () => ({ outcome: 'injected' }))
  const settle = vi.fn()
  const turns = new AcpStructuredTurns({
    connection: { prompt, cancel, requestExtension },
    lane,
    steering: { sessionId: 'omp-session', protocol: ACP_EXTENSION_SESSION_STEERING },
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    agentName: 'OMP',
    now: () => 5,
    settle,
    sessionLost: (error) => {
      throw error
    }
  })
  try {
    lane.apply(acpSessionNotRestoredRow('loss-1', 'omp-session', 'OMP', 'missing'))
    turns.adoptEarlier('work', () => earlier.promise, undefined, true)
    expect(lane.promptTurnIdentity('work')).toBeNull()
    const text = 'Mail queued during backpressure'
    turns.dispatch(
      { clientMessageId: 'mail', requestedAt: 6, prompt: [{ type: 'text', text }] },
      'mail'
    )
    expect(requestExtension).not.toHaveBeenCalled()

    blocked = false
    lane.retry()
    expect(lane.promptTurnIdentity('work')).not.toBeNull()
    await vi.waitFor(() =>
      expect(settle).toHaveBeenCalledWith(
        expect.objectContaining({
          clientMessageId: 'mail',
          answeredInTurn: { via: 'steer', turn: lane.promptTurnIdentity('work') }
        })
      )
    )
    expect(requestExtension).toHaveBeenCalledExactlyOnceWith('_session/steering', {
      sessionId: 'omp-session',
      prompt: [{ type: 'text', text }]
    })
    expect(cancel).not.toHaveBeenCalled()
    expect(prompt).not.toHaveBeenCalled()
  } finally {
    earlier.resolve({ stopReason: 'end_turn' })
    await earlier.promise
    lane.dispose()
  }
})
