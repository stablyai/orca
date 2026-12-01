import { expect, it, vi } from 'vitest'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { OMP_ACP_DIALECT } from '../acp-dialects/omp-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { acpSessionNotRestoredRow } from '../session/start/acp-session-reopen-failure'
import { AcpStructuredTurns } from './acp-structured-turns'

it('injects mail when journal backpressure releases the already running prompt turn', async () => {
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
  const first = Promise.withResolvers<{ stopReason: 'end_turn' }>()
  const prompt = vi.fn(() => first.promise)
  const cancel = vi.fn(async () => {})
  const requestExtension = vi.fn(async () => ({ outcome: 'injected' }))
  const settle = vi.fn()
  const turns = new AcpStructuredTurns({
    connection: { prompt, cancel, requestExtension },
    lane,
    steeringSessionId: 'omp-session',
    withdrawRequests: () => {},
    agentName: 'OMP',
    now: () => 3,
    settle,
    sessionLost: (error) => {
      throw error
    }
  })
  try {
    turns.dispatch(
      { clientMessageId: 'work', requestedAt: 1, prompt: [{ type: 'text', text: 'Keep working' }] },
      'cancel'
    )
    const text = 'Use the new instructions'
    turns.dispatch(
      { clientMessageId: 'mail', requestedAt: 2, prompt: [{ type: 'text', text }] },
      'mail'
    )
    expect(prompt).toHaveBeenCalledTimes(1)
    expect(requestExtension).not.toHaveBeenCalled()

    blocked = false
    lane.retry()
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
    expect(prompt).toHaveBeenCalledTimes(1)
  } finally {
    first.resolve({ stopReason: 'end_turn' })
    await first.promise
    lane.dispose()
  }
})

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

it('does not reset an unprompted agent turn quiet timer on usage_update or empty metadata frames', async () => {
  vi.useFakeTimers()
  const ended = vi.fn()
  const lane = antigravityLane(undefined, ended)
  const notify = (update: Record<string, unknown>, at: number) =>
    lane.apply(
      lane.translator.notification('session/update', { sessionId: 'agy-session', update }, at)
    )
  try {
    notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done' } }, 1_000)
    expect(lane.translator.agentTurnCalls()).not.toBeNull()
    await vi.advanceTimersByTimeAsync(15_000)
    notify({ sessionUpdate: 'usage_update', used: 50, size: 1000 }, 16_000)
    notify({ sessionUpdate: 'session_info_update', title: 'Updated' }, 17_000)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(ended).toHaveBeenCalledTimes(1)
    expect(lane.translator.agentTurnCalls()).toBeNull()
  } finally {
    vi.useRealTimers()
    lane.dispose()
  }
})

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
    steeringSessionId: 'omp-session',
    withdrawRequests: () => {},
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
    steeringSessionId: 'omp-session',
    withdrawRequests: () => {},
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
