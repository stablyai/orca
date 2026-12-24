import { expect, it, vi } from 'vitest'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { ACP_EXTENSION_SESSION_STEERING } from '../acp-dialects/acp-steering-dialect'
import { OMP_ACP_DIALECT } from '../acp-dialects/omp-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { ACP_PROMPT_REQUIRED_GRACE_MS } from './acp-pending-steers'
import { AcpStructuredTurns } from './acp-structured-turns'
import type { AcpDispatchSettlement } from './acp-turn-dispatch-contract'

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
    steering: { sessionId: 'omp-session', protocol: ACP_EXTENSION_SESSION_STEERING },
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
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

it.each(['already armed', 'later retry'])(
  'preserves pending input without recycling after an interrupt: %s',
  async (order) => {
    vi.useFakeTimers()
    const lane = antigravityLane((id) => turns.accept(id))
    const first = Promise.withResolvers<{ stopReason: 'cancelled' | 'end_turn' }>()
    const prompts: unknown[] = []
    const recycle = vi.fn()
    const turns = new AcpStructuredTurns({
      connection: {
        prompt: (content) => {
          prompts.push(content)
          return prompts.length === 1 ? first.promise : Promise.resolve({ stopReason: 'end_turn' })
        },
        cancel: async () => {},
        requestExtension: async () => ({})
      },
      lane,
      withdrawRequests: () => {},
      withdrawPromptRequests: () => {},
      agentName: 'Antigravity',
      now: () => 10,
      settle: () => {},
      sessionLost: (error) => {
        throw error
      },
      cancelGraceMs: 100,
      onCancelTimeout: recycle
    })
    const send = (text: string) =>
      turns.dispatch(
        { clientMessageId: text, requestedAt: 1, prompt: [{ type: 'text', text }] },
        'cancel'
      )
    try {
      send('active')
      if (order === 'already armed') {
        send('next')
        expect(turns.interruptActiveTurn('p:agy-session:prompt%3Aactive')).toBe(true)
      } else {
        expect(turns.interruptActiveTurn('p:agy-session:prompt%3Aactive')).toBe(true)
        send('next')
      }
      await vi.advanceTimersByTimeAsync(100)
      expect(recycle).not.toHaveBeenCalled()
      first.resolve({ stopReason: 'cancelled' })
      await turns.whenIdle()
      expect(prompts).toEqual([
        [{ type: 'text', text: 'active' }],
        [{ type: 'text', text: 'next' }]
      ])
    } finally {
      vi.useRealTimers()
      lane.dispose()
    }
  }
)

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

/** The turn ends the lane applied, as the journal row would read them. */
const turnEnds = (lane: AcpStructuredLane) => {
  const ends: Extract<ProviderTimelineEvent, { type: 'turn.end' }>[] = []
  const apply = lane.apply.bind(lane)
  vi.spyOn(lane, 'apply').mockImplementation((events) => {
    ends.push(...events.flatMap((event) => (event.type === 'turn.end' ? [event] : [])))
    apply(events)
  })
  return ends
}

it('keeps a permission-mode cancel a stop while mail waits to be injected', async () => {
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
    onFailed: expect.unreachable
  })
  const ends = turnEnds(lane)
  const first = Promise.withResolvers<{ stopReason: 'cancelled' }>()
  const cancel = vi.fn(async () => {})
  // The injection is still in flight when the permission switch cancels the prompt.
  const requestExtension = vi.fn(() => new Promise<never>(() => {}))
  const turns = new AcpStructuredTurns({
    connection: { prompt: () => first.promise, cancel, requestExtension },
    lane,
    steering: { sessionId: 'omp-session', protocol: ACP_EXTENSION_SESSION_STEERING },
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    agentName: 'OMP',
    now: () => 3,
    settle: () => {},
    sessionLost: () => expect.unreachable()
  })
  try {
    turns.dispatch({ clientMessageId: 'work', requestedAt: 1, prompt: [] }, 'cancel')
    turns.dispatch({ clientMessageId: 'mail', requestedAt: 2, prompt: [] }, 'mail')
    await vi.waitFor(() => expect(requestExtension).toHaveBeenCalledTimes(1))
    expect(turns.holdsSteers()).toBe(true)
    turns.interruptForPermissionTransition()
    expect(cancel).toHaveBeenCalledTimes(1)
    first.resolve({ stopReason: 'cancelled' })
    await vi.waitFor(() => expect(ends).toHaveLength(1))
    expect(ends[0]).toMatchObject({ outcome: 'cancellation' })
    expect(ends[0]).not.toHaveProperty('steered')
  } finally {
    lane.dispose()
  }
})

it('never marks a steer-cancel whose session the agent lost as steered', async () => {
  const lane = antigravityLane((id) => turns.accept(id))
  const ends = turnEnds(lane)
  const first = Promise.withResolvers<{ stopReason: 'cancelled' }>()
  const sessionLost = vi.fn()
  const turns = new AcpStructuredTurns({
    connection: {
      prompt: () => first.promise,
      cancel: async () => {},
      requestExtension: async () => ({})
    },
    lane,
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    agentName: 'Antigravity',
    now: () => 10,
    settle: () => {},
    sessionLost
  })
  try {
    turns.dispatch({ clientMessageId: 'turn-1', requestedAt: 1, prompt: [] }, 'cancel')
    turns.dispatch({ clientMessageId: 'steer-1', requestedAt: 2, prompt: [] }, 'cancel')
    const text =
      'Agent connection was lost and could not be re-established: Failed to rebuild agent: gone'
    lane.apply(
      lane.translator.notification(
        'session/update',
        {
          sessionId: 'agy-session',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
        },
        5
      )
    )
    first.resolve({ stopReason: 'cancelled' })
    await vi.waitFor(() => expect(sessionLost).toHaveBeenCalledTimes(1))
    expect(ends.at(-1)).toMatchObject({ outcome: 'cancellation' })
    expect(ends.at(-1)).not.toHaveProperty('steered')
  } finally {
    lane.dispose()
  }
})

it('cancels on promptRequired only after the settle grace and clears the timer on stop or dispose', async () => {
  vi.useFakeTimers()
  const open = () => {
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
      onFailed: expect.unreachable
    })
    const first = Promise.withResolvers<{ stopReason: 'end_turn' | 'cancelled' }>()
    const prompt = vi.fn(() => first.promise)
    const cancel = vi.fn(async () => {})
    const requestExtension = vi.fn(async () => ({ outcome: 'promptRequired', queue: 'steering' }))
    const turns = new AcpStructuredTurns({
      connection: { prompt, cancel, requestExtension },
      lane,
      steering: { sessionId: 'omp-session', protocol: ACP_EXTENSION_SESSION_STEERING },
      withdrawRequests: () => {},
      withdrawPromptRequests: () => {},
      agentName: 'OMP',
      now: () => 10,
      settle: () => {},
      sessionLost: () => expect.unreachable()
    })
    turns.dispatch({ clientMessageId: 'turn-1', requestedAt: 1, prompt: [] }, 'cancel')
    turns.dispatch(
      { clientMessageId: 'steer-1', requestedAt: 2, prompt: [{ type: 'text', text: 'Next' }] },
      'steer'
    )
    return { lane, first, cancel, requestExtension, turns }
  }
  try {
    // Stuck prompt: no cancel before the grace expires, one cancel when it does.
    const stuck = open()
    await Promise.resolve()
    expect(stuck.requestExtension).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(ACP_PROMPT_REQUIRED_GRACE_MS - 1)
    expect(stuck.cancel).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(stuck.cancel).toHaveBeenCalledTimes(1)
    stuck.first.resolve({ stopReason: 'cancelled' })
    await Promise.resolve()
    stuck.lane.dispose()

    // Clearing on settle, stop(), and end() leaves no timer to fire later.
    for (const action of ['settle', 'stop', 'end'] as const) {
      const chat = open()
      await Promise.resolve()
      expect(chat.requestExtension).toHaveBeenCalledTimes(1)
      if (action === 'settle') {
        chat.first.resolve({ stopReason: 'end_turn' })
        await Promise.resolve()
      } else if (action === 'stop') {
        chat.turns.stop(20)
      } else {
        chat.turns.end('disposed')
      }
      await vi.advanceTimersByTimeAsync(ACP_PROMPT_REQUIRED_GRACE_MS)
      expect(chat.cancel).not.toHaveBeenCalled()
      chat.first.resolve({ stopReason: 'end_turn' })
      chat.lane.dispose()
    }
  } finally {
    vi.useRealTimers()
  }
})

it('does not cancel a promptRequired turn while an OMP async follow-up has an in_progress tool call or recent session/update', async () => {
  vi.useFakeTimers()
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
    onFailed: expect.unreachable
  })
  const first = Promise.withResolvers<{ stopReason: 'end_turn' | 'cancelled' }>()
  const second = Promise.withResolvers<{ stopReason: 'end_turn' }>()
  const prompt = vi
    .fn<() => Promise<{ stopReason: 'end_turn' | 'cancelled' }>>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
  const cancel = vi.fn(async () => {
    first.resolve({ stopReason: 'cancelled' })
  })
  const requestExtension = vi.fn(async () => ({ outcome: 'promptRequired', queue: 'steering' }))
  const settle = vi.fn()
  const turns = new AcpStructuredTurns({
    connection: { prompt, cancel, requestExtension },
    lane,
    steering: { sessionId: 'omp-session', protocol: ACP_EXTENSION_SESSION_STEERING },
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    agentName: 'OMP',
    now: () => Date.now(),
    settle,
    sessionLost: () => expect.unreachable()
  })
  const notify = (update: Record<string, unknown>) =>
    lane.apply(
      lane.translator.notification(
        'session/update',
        { sessionId: 'omp-session', update },
        Date.now()
      )
    )
  try {
    turns.dispatch(
      { clientMessageId: 'turn-1', requestedAt: 1, prompt: [{ type: 'text', text: 'Run bg' }] },
      'cancel'
    )
    // Post-agent_end follow-up starts a foreground bash tool lasting 5s (real OMP wire shape).
    notify({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'STARTED_BG' }
    })
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'followup-bash',
      name: 'bash',
      title: '$ sleep 5 && echo FOLLOWUP_DONE',
      kind: 'execute',
      status: 'pending'
    })
    turns.dispatch(
      {
        clientMessageId: 'send-now-1',
        requestedAt: 2,
        prompt: [{ type: 'text', text: 'Reply with AFTER_SEND_NOW only.' }]
      },
      'steer'
    )
    await Promise.resolve()
    expect(requestExtension).toHaveBeenCalledTimes(1)

    // Tool transitions to in_progress and runs well past the 1.5s grace.
    notify({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'followup-bash',
      status: 'in_progress'
    })
    await vi.advanceTimersByTimeAsync(ACP_PROMPT_REQUIRED_GRACE_MS * 3)
    expect(cancel).not.toHaveBeenCalled()
    expect(prompt).toHaveBeenCalledTimes(1)

    // Tool completes, then follow-up streams final text within 1.5s and settles as end_turn.
    notify({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'followup-bash',
      status: 'completed'
    })
    await vi.advanceTimersByTimeAsync(ACP_PROMPT_REQUIRED_GRACE_MS - 300)
    expect(cancel).not.toHaveBeenCalled()
    notify({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'FOLLOWUP_COMPLETE' }
    })
    await vi.advanceTimersByTimeAsync(ACP_PROMPT_REQUIRED_GRACE_MS - 300)
    expect(cancel).not.toHaveBeenCalled()

    first.resolve({ stopReason: 'end_turn' })
    await Promise.resolve()
    await Promise.resolve()
    expect(cancel).not.toHaveBeenCalled()
    expect(prompt).toHaveBeenCalledTimes(2)

    second.resolve({ stopReason: 'end_turn' })
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(ACP_PROMPT_REQUIRED_GRACE_MS)
    expect(cancel).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
    first.resolve({ stopReason: 'end_turn' })
    second.resolve({ stopReason: 'end_turn' })
    lane.dispose()
  }
})

it('cancels once a promptRequired follow-up finishes its tool and goes quiet past the grace', async () => {
  vi.useFakeTimers()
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
    onFailed: expect.unreachable
  })
  const first = Promise.withResolvers<{ stopReason: 'end_turn' | 'cancelled' }>()
  const second = Promise.withResolvers<{ stopReason: 'end_turn' }>()
  const prompt = vi
    .fn<() => Promise<{ stopReason: 'end_turn' | 'cancelled' }>>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
  const cancel = vi.fn(async () => {
    first.resolve({ stopReason: 'cancelled' })
  })
  const requestExtension = vi.fn(async () => ({ outcome: 'promptRequired', queue: 'steering' }))
  const turns = new AcpStructuredTurns({
    connection: { prompt, cancel, requestExtension },
    lane,
    steering: { sessionId: 'omp-session', protocol: ACP_EXTENSION_SESSION_STEERING },
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    agentName: 'OMP',
    now: () => Date.now(),
    settle: () => {},
    sessionLost: () => expect.unreachable()
  })
  const notify = (update: Record<string, unknown>) =>
    lane.apply(
      lane.translator.notification(
        'session/update',
        { sessionId: 'omp-session', update },
        Date.now()
      )
    )
  try {
    turns.dispatch({ clientMessageId: 'turn-1', requestedAt: 1, prompt: [] }, 'cancel')
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-1',
      title: '$ sleep 5',
      name: 'bash',
      kind: 'execute',
      status: 'in_progress'
    })
    turns.dispatch(
      { clientMessageId: 'send-now-1', requestedAt: 2, prompt: [{ type: 'text', text: 'Next' }] },
      'steer'
    )
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(ACP_PROMPT_REQUIRED_GRACE_MS * 2)
    expect(cancel).not.toHaveBeenCalled()

    // Tool finishes, then the turn wedges with no further updates or prompt response.
    notify({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed' })
    await vi.advanceTimersByTimeAsync(ACP_PROMPT_REQUIRED_GRACE_MS - 1)
    expect(cancel).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(cancel).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    await Promise.resolve()
    expect(prompt).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
    first.resolve({ stopReason: 'end_turn' })
    second.resolve({ stopReason: 'end_turn' })
    lane.dispose()
  }
})

it('cancels a promptRequired turn waiting only on OMP async background jobs, even while they stream progress, yet still defers for a foreground tool', async () => {
  vi.useFakeTimers()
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
    onFailed: expect.unreachable
  })
  const first = Promise.withResolvers<{ stopReason: 'end_turn' | 'cancelled' }>()
  const second = Promise.withResolvers<{ stopReason: 'end_turn' }>()
  const prompt = vi
    .fn<() => Promise<{ stopReason: 'end_turn' | 'cancelled' }>>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
  const cancel = vi.fn(async () => {
    first.resolve({ stopReason: 'cancelled' })
  })
  const requestExtension = vi.fn(async () => ({ outcome: 'promptRequired', queue: 'steering' }))
  const turns = new AcpStructuredTurns({
    connection: { prompt, cancel, requestExtension },
    lane,
    steering: { sessionId: 'omp-session', protocol: ACP_EXTENSION_SESSION_STEERING },
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    agentName: 'OMP',
    now: () => Date.now(),
    settle: () => {},
    sessionLost: () => expect.unreachable()
  })
  const notify = (update: Record<string, unknown>) =>
    lane.apply(
      lane.translator.notification(
        'session/update',
        { sessionId: 'omp-session', update },
        Date.now()
      )
    )
  try {
    turns.dispatch(
      { clientMessageId: 'turn-1', requestedAt: 1, prompt: [{ type: 'text', text: 'Run e2e' }] },
      'cancel'
    )
    // Real OMP async bash lifecycle (explicit async: true and auto-backgrounded) -> agent_end wait.
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'bg-bash',
      name: 'bash',
      title: '$ xcodebuild test',
      kind: 'execute',
      status: 'pending',
      rawInput: { command: 'xcodebuild test', async: true }
    })
    notify({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'bg-bash',
      status: 'completed',
      rawOutput: {
        content: [{ type: 'text', text: 'Job bash_1 started' }],
        details: { async: { state: 'running', jobId: 'bash_1', type: 'bash' } }
      }
    })
    // Background job emits an in_progress frame and OMP finishes its text reply.
    notify({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'bg-bash',
      status: 'in_progress',
      rawOutput: {
        content: [{ type: 'text', text: 'Suite 1/50 running' }],
        details: { async: { state: 'running', jobId: 'bash_1', type: 'bash' } }
      }
    })
    notify({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Started the iOS e2e run in the background.' }
    })

    // A still-open foreground task call that emits details.async before returning must still defer cancel.
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'fg-task',
      name: 'task',
      title: 'Run inline checks',
      kind: 'other',
      status: 'pending',
      rawInput: { tasks: [{ id: 'inline' }, { id: 'async' }] }
    })
    notify({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'fg-task',
      status: 'in_progress',
      rawOutput: {
        content: [{ type: 'text', text: '1/2 running' }],
        details: { async: { state: 'running', jobId: 'task_1', type: 'task' } }
      }
    })
    turns.dispatch(
      { clientMessageId: 'steer-1', requestedAt: 2, prompt: [{ type: 'text', text: 'Status?' }] },
      'steer'
    )
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(ACP_PROMPT_REQUIRED_GRACE_MS * 2)
    expect(cancel).not.toHaveBeenCalled()

    // Once the foreground task returns (leaving background jobs running), streaming job progress must not defer cancel.
    notify({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'fg-task',
      status: 'completed',
      rawOutput: {
        content: [{ type: 'text', text: 'Inline done; async running' }],
        details: { async: { state: 'running', jobId: 'task_1', type: 'task' } }
      }
    })
    await vi.advanceTimersByTimeAsync(ACP_PROMPT_REQUIRED_GRACE_MS - 500)
    notify({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'bg-bash',
      status: 'in_progress',
      rawOutput: {
        content: [{ type: 'text', text: 'Suite 2/50 running' }],
        details: { async: { state: 'running', jobId: 'bash_1', type: 'bash' } }
      }
    })
    notify({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'fg-task',
      status: 'in_progress',
      rawOutput: {
        content: [{ type: 'text', text: 'Async subagent running' }],
        details: { async: { state: 'running', jobId: 'task_1', type: 'task' } }
      }
    })
    expect(cancel).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(500)
    expect(cancel).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    await Promise.resolve()
    expect(prompt).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
    first.resolve({ stopReason: 'end_turn' })
    second.resolve({ stopReason: 'end_turn' })
    lane.dispose()
  }
})

it('keeps a permission-mode cancel as stop on a waiting prompt steer across a close wind-down in both reply orders', async () => {
  for (const order of ['early-steer-reply', 'late-steer-reply'] as const) {
    const settlements: AcpDispatchSettlement[] = []
    const lane = antigravityLane((id) => turns.accept(id))
    const ends = turnEnds(lane)
    const first = Promise.withResolvers<{ stopReason: 'cancelled' }>()
    const steer = Promise.withResolvers<{ stopReason: 'cancelled' }>()
    const prompt = vi
      .fn<() => Promise<{ stopReason: 'cancelled' }>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(steer.promise)
    const turns = new AcpStructuredTurns({
      connection: { prompt, cancel: async () => {}, requestExtension: async () => ({}) },
      lane,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      withdrawRequests: () => {},
      withdrawPromptRequests: () => {},
      agentName: 'Antigravity',
      now: () => 10,
      settle: (settlement) => settlements.push(settlement),
      sessionLost: () => expect.unreachable()
    })
    try {
      turns.dispatch({ clientMessageId: 'first', requestedAt: 1, prompt: [] }, 'cancel')
      turns.dispatch({ clientMessageId: 'steer', requestedAt: 2, prompt: [] }, 'steer')
      expect(prompt).toHaveBeenCalledTimes(2)
      turns.interruptForPermissionTransition()
      turns.stop(10, 'close')
      if (order === 'early-steer-reply') {
        steer.resolve({ stopReason: 'cancelled' })
        await Promise.resolve()
        first.resolve({ stopReason: 'cancelled' })
      } else {
        first.resolve({ stopReason: 'cancelled' })
        await Promise.resolve()
        steer.resolve({ stopReason: 'cancelled' })
      }
      await vi.waitFor(() => expect(turns.running).toBe(false))
      // The steer was never read: it opens no turn and settles not answered, as a Stop's.
      expect(ends, order).toHaveLength(1)
      expect(ends[0], order).toMatchObject({ state: 'interrupted' })
      expect(
        settlements.find((each) => each.clientMessageId === 'steer'),
        order
      ).toMatchObject({
        notAnswered: 'stop'
      })
    } finally {
      lane.dispose()
    }
  }
})
