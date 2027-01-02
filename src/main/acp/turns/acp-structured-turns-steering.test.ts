import { expect, it, vi } from 'vitest'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { DSH_ACP_DIALECT } from '../acp-dialects/dsh-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { acpStructuredPermissionHandler } from '../requests/acp-structured-permission-handler'
import { interruptAcpTurn } from './acp-structured-stop'
import { AcpStructuredTurns } from './acp-structured-turns'
const antigravityLane = (
  onInputAccepted = (_id: string) => {},
  onAgentTurnEnded?: () => void,
  dialect = ANTIGRAVITY_ACP_DIALECT
) =>
  new AcpStructuredLane({
    sink: { tryAppendTransition: () => ({ accepted: true }) },
    sessionId: 'chat',
    providerSessionId: 'agy-session',
    agent: 'antigravity',
    agentName: 'Antigravity',
    generation: 'generation',
    dialect,
    logger: createStructuredAgentSessionLogger(),
    onInputAccepted,
    onAgentTurnEnded,
    onFailed: expect.unreachable
  })

it('keeps Stop active through a backpressured pending turn and cancels a request that arrives late', async () => {
  const lane = antigravityLane()
  const turns = new AcpStructuredTurns({
    connection: {
      prompt: () => new Promise(() => {}),
      cancel: vi.fn(async () => {}),
      requestExtension: async () => ({})
    },
    lane,
    dialect: ANTIGRAVITY_ACP_DIALECT,
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    agentName: 'Antigravity',
    now: () => 10,
    settle: () => {},
    sessionLost: () => expect.unreachable()
  })
  const sink = lane['deps'].sink
  const spy = vi.spyOn(sink, 'tryAppendTransition').mockReturnValue({
    accepted: false,
    reason: 'backpressure'
  })
  try {
    lane.apply([{ type: 'turn.open', turn: 'prompt:bp-turn', at: 10 }])
    expect(lane.openTurnId).toBeNull()
    expect(lane.pendingOpenTurnId).toBeTruthy()
    expect(turns.running).toBe(false)
    const session = {
      lane,
      turns,
      prompts: { size: 0, withdrawAll: vi.fn() },
      connection: { cancel: vi.fn(async () => {}) }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stop helper reads only lane, turns, prompts and connection.
    interruptAcpTurn(session as never, 'stop')
    expect(turns.stopped).toBe(true)
    expect(turns.acceptsRequests).toBe(false)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler returns cancelled before reading its request, spec or prompts.
    const empty = {} as never
    const handler = acpStructuredPermissionHandler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler returns cancelled before reading the spec or prompts.
      () => ({ lane, turns }) as never,
      empty,
      empty
    )
    await expect(handler(empty, empty)).resolves.toEqual({
      outcome: { outcome: 'cancelled' }
    })

    // Once the journal drains, the same turn opens; Stop remains active until that turn ends.
    spy.mockRestore()
    lane.retry()
    expect(lane.openTurnId).toBeTruthy()
    expect(turns.stopped).toBe(true)
    lane.apply([{ type: 'turn.end', turn: 'prompt:bp-turn', at: 20, state: 'completed' }])
    await Promise.resolve()
    await Promise.resolve()
    expect(turns.stopped).toBe(false)
    expect(turns.acceptsRequests).toBe(true)
  } finally {
    spy.mockRestore()
    turns.end('test over')
    lane.dispose()
  }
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

it.each([
  { beside: 'nothing else', cancelled: true },
  { beside: 'another running call', open: 'bash', cancelled: false },
  { beside: 'a goal the cancel would pause', done: 'create_goal', cancelled: false },
  { beside: 'an open question', requestsOpen: true, cancelled: false },
  { beside: 'an agent kept from an earlier app', agentKept: true, cancelled: false },
  { beside: 'a run that reads its result', watched: true, cancelled: false }
])('lets mail cancel a DSH input wait: $beside', async (wait) => {
  vi.useFakeTimers()
  const lane = antigravityLane(undefined, undefined, DSH_ACP_DIALECT)
  const cancel = vi.fn(async () => {})
  const turns = new AcpStructuredTurns({
    connection: {
      prompt: (...args) => {
        args[4]?.onBeforeSend?.()
        return new Promise(() => {})
      },
      cancel,
      requestExtension: async () => ({})
    },
    lane,
    dialect: DSH_ACP_DIALECT,
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    requestsOpen: () => wait.requestsOpen === true,
    agentKept: wait.agentKept,
    agentName: 'DSH',
    now: () => 10,
    settle: () => {},
    sessionLost: () => expect.unreachable()
  })
  const call = (title: string, status: string) => {
    const update = { sessionUpdate: 'tool_call', toolCallId: title, title, status }
    lane.apply(
      lane.translator.notification('session/update', { sessionId: 'agy-session', update }, 10)
    )
    turns.syncQueueBoundary()
  }
  try {
    turns.dispatch(
      {
        clientMessageId: 'turn-1',
        requestedAt: 1,
        prompt: [],
        ...(wait.watched ? {} : { unwatched: true as const })
      },
      'steer'
    )
    if (wait.done) {
      call(wait.done, 'completed')
    }
    call('wait_agent', 'in_progress')
    if (wait.open) {
      call(wait.open, 'in_progress')
    }
    turns.dispatch(
      { clientMessageId: 'mail-1', requestedAt: 2, prompt: [], automaticRelease: true },
      'mail'
    )
    expect(cancel).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(cancel).toHaveBeenCalledTimes(wait.cancelled ? 1 : 0)
  } finally {
    turns.end('test over')
    lane.dispose()
    vi.useRealTimers()
  }
})
