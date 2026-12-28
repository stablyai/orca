import { expect, it, vi } from 'vitest'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { StructuredAgentSessionTransitionStep } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-transition'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { AcpStructuredTurns } from './acp-structured-turns'
const antigravityLane = (
  onInputAccepted = (_id: string) => {},
  onAgentTurnEnded?: () => void,
  steps?: StructuredAgentSessionTransitionStep[]
) =>
  new AcpStructuredLane({
    sink: {
      tryAppendTransition: (transition) => {
        steps?.push(...transition.steps)
        transition.onPublished?.()
        return { accepted: true }
      }
    },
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

function quietTurnsRig() {
  const steps: StructuredAgentSessionTransitionStep[] = []
  const lane = antigravityLane((id) => turns.accept(id), undefined, steps)
  const first = Promise.withResolvers<{ stopReason: 'end_turn' }>()
  const second = Promise.withResolvers<{ stopReason: 'end_turn' }>()
  let promptCalls = 0
  const prompt = vi.fn(() => (++promptCalls === 1 ? first.promise : second.promise))
  const settle = vi.fn()
  let clock = 1_000
  const turns = new AcpStructuredTurns({
    connection: {
      prompt,
      cancel: async () => {},
      requestExtension: async () => ({})
    },
    lane,
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    agentName: 'Antigravity',
    dialect: ANTIGRAVITY_ACP_DIALECT,
    now: () => clock,
    settle,
    sessionLost: () => expect.unreachable()
  })
  const notify = (update: Record<string, unknown>, at: number): void => {
    clock = at
    lane.apply(
      lane.translator.notification('session/update', { sessionId: 'agy-session', update }, at)
    )
  }
  const text = (body: string, at: number): void =>
    notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: body } }, at)
  const turnEnds = (): unknown[] =>
    steps.flatMap((step) => {
      if (step.kind !== 'settlement' || step.resolution.kind !== 'timeline-settlement') {
        return []
      }
      const ending = step.resolution.ending
      if (!ending || ending.turns === 'running') {
        return []
      }
      return ending.turns
        .filter((turn) => JSON.stringify(turn).includes('turn-1'))
        .map(() => ending.end)
    })
  return { lane, turns, steps, first, second, prompt, settle, notify, text, turnEnds }
}

it('settles a prompted turn after quiet silence following the final reply, and the next prompt still goes out', async () => {
  vi.useFakeTimers()
  const rig = quietTurnsRig()
  const { lane, turns, first, prompt, settle, notify, text, turnEnds } = rig
  try {
    turns.dispatch({ clientMessageId: 'turn-1', requestedAt: 1_000, prompt: [] }, 'cancel')
    text('All done.', 2_000)
    notify({ sessionUpdate: 'usage_update', used: 120, size: 1000 }, 41_000)
    // 60s of silence since the final reply (passive usage frames do not restart it).
    await vi.advanceTimersByTimeAsync(59_998)
    expect(turns.running).toBe(true)
    await vi.advanceTimersByTimeAsync(2)
    expect(turns.running).toBe(false)
    expect(lane.openTurnId).toBeNull()
    expect(turnEnds()).toEqual([
      expect.objectContaining({ state: 'completed', completedAt: 2_000, outcome: 'success' })
    ])
    expect(settle).toHaveBeenCalledWith(
      expect.objectContaining({ clientMessageId: 'turn-1', providerIdentity: expect.anything() })
    )
    expect(settle.mock.calls.filter(([s]) => s.clientMessageId === 'turn-1')).toHaveLength(1)

    // The next prompt is not blocked by the still-unanswered wire prompt.
    turns.dispatch({ clientMessageId: 'turn-2', requestedAt: 62_000, prompt: [] }, 'cancel')
    expect(prompt).toHaveBeenCalledTimes(2)
    // A late answer for the first prompt must not settle anything again.
    first.resolve({ stopReason: 'end_turn' })
    await Promise.resolve()
    expect(settle.mock.calls.filter(([s]) => s.clientMessageId === 'turn-1')).toHaveLength(1)
  } finally {
    vi.useRealTimers()
    first.resolve({ stopReason: 'end_turn' })
    rig.second.resolve({ stopReason: 'end_turn' })
    lane.dispose()
  }
})

it('settles a prompted turn whose reply is held open by a silent orphaned background task and subagent (#80148)', async () => {
  vi.useFakeTimers()
  const rig = quietTurnsRig()
  const { lane, turns, first, settle, text, turnEnds } = rig
  try {
    turns.dispatch({ clientMessageId: 'turn-1', requestedAt: 1_000, prompt: [] }, 'cancel')
    // An earlier subagent's command is still recorded running, and the subagent never ended.
    lane.apply(
      lane.translator.backgroundTasks.translate(
        [{ taskId: 'bg-1', state: 'working', fallbackLabel: 'tasklist /FO CSV' }],
        { thread: 'agy-session' }
      )
    )
    lane.apply(
      lane.translator.subagents.translate(
        [{ id: 'sub-1', state: 'working', label: 'Research' }],
        { thread: 'agy-session' },
        1_500
      )
    )
    text('Final answer.', 2_000)
    // The clean-case window alone must not cut a turn with live background work.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(turns.running).toBe(true)
    await vi.advanceTimersByTimeAsync(539_999)
    expect(turns.running).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(turns.running).toBe(false)
    expect(lane.openTurnId).toBeNull()
    expect(turnEnds()).toEqual([
      expect.objectContaining({ state: 'completed', completedAt: 2_000, outcome: 'success' })
    ])
    expect(settle.mock.calls.filter(([s]) => s.clientMessageId === 'turn-1')).toHaveLength(1)
    first.resolve({ stopReason: 'end_turn' })
    await Promise.resolve()
    expect(settle.mock.calls.filter(([s]) => s.clientMessageId === 'turn-1')).toHaveLength(1)
  } finally {
    vi.useRealTimers()
    first.resolve({ stopReason: 'end_turn' })
    rig.second.resolve({ stopReason: 'end_turn' })
    lane.dispose()
  }
})

it('does not quiet-settle during reasoning, running tools, post-tool silence, open requests, or after Stop', async () => {
  vi.useFakeTimers()
  const rig = quietTurnsRig()
  const { lane, turns, first, settle, notify, text } = rig
  try {
    turns.dispatch({ clientMessageId: 'turn-1', requestedAt: 1_000, prompt: [] }, 'cancel')
    notify(
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking...' } },
      2_000
    )
    text('   \n', 3_000)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(turns.running).toBe(true)

    text('Checking.', 125_000)
    notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call-1',
        title: 'read',
        kind: 'read',
        status: 'in_progress'
      },
      126_000
    )
    await vi.advanceTimersByTimeAsync(120_000)
    expect(turns.running).toBe(true)
    notify(
      { sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed' },
      247_000
    )
    await vi.advanceTimersByTimeAsync(120_000)
    expect(turns.running).toBe(true)

    text('Need approval.', 370_000)
    lane.agentTurn.awaitRequests(true)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(turns.running).toBe(true)
    lane.agentTurn.awaitRequests(false)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(turns.running).toBe(true)

    text('One more thing.', 615_000)
    turns.stop(616_000)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(lane.openTurnId).not.toBeNull()
    // Only the dispatch-time acceptance; quiet settlement never fired.
    expect(settle.mock.calls.filter(([s]) => s.clientMessageId === 'turn-1')).toHaveLength(1)
  } finally {
    vi.useRealTimers()
    first.resolve({ stopReason: 'end_turn' })
    rig.second.resolve({ stopReason: 'end_turn' })
    lane.dispose()
  }
})
