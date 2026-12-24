import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { OPENCODE_REACTIVE_ACP_DIALECT } from '../acp-dialects/opencode-dialect'
import { opencodeTurnProbe } from '../acp-dialects/opencode-turn-probe'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'
import { carryOnKeptAcpAgent } from '../session/start/acp-kept-turn'
import { AcpAgentError } from '../transport/acp-errors'
import { AcpStructuredLane } from './acp-structured-lane'

const SESSION = 'ses_1'
const idle = async (): Promise<unknown> => ({ outcome: 'promptRequired', reason: 'noRunningTurn' })
const busy = (): Promise<unknown> =>
  Promise.reject(new AcpAgentError(-32602, 'Invalid params', { field: 'prompt' }))

let lane: AcpStructuredLane
let answer: () => Promise<unknown> = idle

const say = (text: string, messageId = 'msg_1') =>
  lane.apply(
    lane.translator.notification(
      'session/update',
      {
        sessionId: SESSION,
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId,
          content: { type: 'text', text }
        }
      },
      Date.now()
    )
  )

beforeEach(() => {
  vi.useFakeTimers()
  answer = idle
  lane = new AcpStructuredLane({
    sink: { tryAppendTransition: () => ({ accepted: true }) },
    sessionId: 'chat',
    providerSessionId: SESSION,
    agent: 'opencode',
    agentName: 'OpenCode',
    generation: 'generation',
    dialect: OPENCODE_REACTIVE_ACP_DIALECT,
    logger: createStructuredAgentSessionLogger(),
    onInputAccepted: () => {},
    onFailed: expect.unreachable
  })
  lane.agentTurn.probe = opencodeTurnProbe(
    {
      initialize: async () => ({ protocolVersion: 1, _meta: { steering: { supported: true } } }),
      requestExtension: () => answer()
    },
    SESSION
  )
})

afterEach(() => {
  lane.dispose()
  vi.useRealTimers()
})

it('keeps a silent self-started turn open while busy, once OpenCode has also answered idle', async () => {
  answer = busy
  say('Checking the result.')
  await vi.advanceTimersByTimeAsync(21_000)
  expect(lane.openTurnId).toBeNull()

  answer = idle
  await lane.agentTurn.probe?.()
  say('Checking again.', 'msg_2')
  const turn = lane.openTurnId
  expect(turn).toContain('agent%3A')

  answer = busy
  await vi.advanceTimersByTimeAsync(300_000)
  expect(lane.openTurnId).toBe(turn)

  answer = idle
  await vi.advanceTimersByTimeAsync(21_000)
  expect(lane.openTurnId).toBeNull()
})

it('proves idle before the chat opens, so a first prompt cannot hide it', async () => {
  const received = Promise.withResolvers<void>()
  let running = false
  const connection = {
    initialize: async () => ({ protocolVersion: 1, _meta: { steering: { supported: true } } }),
    requestExtension: async () => {
      await received.promise
      return running ? busy() : idle()
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only these fields are read when a fresh agent opens.
  const child = {
    connection,
    lane,
    spec: { dialect: OPENCODE_REACTIVE_ACP_DIALECT },
    journalClosed: null
  } as unknown as AcpStructuredChild
  const { signal } = new AbortController()
  const opening = carryOnKeptAcpAgent('opened', child, { spec: child.spec }, signal)
  void opening.then(() => {
    running = true
  })
  await vi.advanceTimersByTimeAsync(0)
  received.resolve()
  await opening

  say('Checking the result.')
  const turn = lane.openTurnId
  await vi.advanceTimersByTimeAsync(300_000)
  expect(lane.openTurnId).toBe(turn)
})

it('keeps the last text of a message that trails the idle answer', async () => {
  say('Checking')
  const turn = lane.openTurnId
  await vi.advanceTimersByTimeAsync(20_500)
  say(' the result.')
  expect(lane.openTurnId).toBe(turn)
  await vi.advanceTimersByTimeAsync(19_000)
  expect(lane.openTurnId).toBe(turn)
})

it('ends a busy turn 10 minutes after its last activity, even with an answer pending', async () => {
  vi.setSystemTime(0)
  await lane.agentTurn.probe?.()
  answer = busy
  say('Checking')
  const turn = lane.openTurnId
  await vi.advanceTimersByTimeAsync(590_000)
  say(' the result.')
  const applied = vi.spyOn(lane, 'apply')
  await vi.advanceTimersByTimeAsync(579_000)
  answer = () => new Promise(() => {})
  await vi.advanceTimersByTimeAsync(20_000)
  expect(lane.openTurnId).toBe(turn)

  await vi.advanceTimersByTimeAsync(1_000)
  expect(lane.openTurnId).toBeNull()
  expect(applied.mock.calls.flatMap(([events]) => events)).toContainEqual(
    expect.objectContaining({ type: 'turn.end', at: 590_000 })
  )
})

it.each([
  ['an accepted message', async () => ({ outcome: 'injected' })],
  ['another error', () => Promise.reject(new AcpAgentError(-32603, 'Internal error'))],
  ['no answer', () => Promise.reject(new Error('timed out'))]
])('ends the turn and never asks again after %s', async (_name, unexpected) => {
  await lane.agentTurn.probe?.()
  answer = vi.fn(unexpected)
  say('Checking')
  await vi.advanceTimersByTimeAsync(21_000)
  expect(lane.openTurnId).toBeNull()

  say('Another turn.', 'msg_2')
  expect(lane.openTurnId).not.toBeNull()
  await vi.advanceTimersByTimeAsync(21_000)
  expect(lane.openTurnId).toBeNull()
  expect(answer).toHaveBeenCalledTimes(1)
})

it.each([
  ['activity', () => say(' the result.')],
  ['an open request', () => lane.agentTurn.awaitRequests(true)],
  [
    'a newer turn',
    () => {
      lane.agentTurn.end()
      say('Another turn.', 'msg_2')
    }
  ]
])('ignores an idle answer overtaken by %s', async (_name, overtake) => {
  const late = Promise.withResolvers<unknown>()
  answer = () => late.promise
  say('Checking')
  const asked = lane.openTurnId
  await vi.advanceTimersByTimeAsync(20_000)
  expect(lane.openTurnId).toBe(asked)

  overtake()
  const current = lane.openTurnId
  expect(current).not.toBeNull()
  late.resolve(await idle())
  await vi.advanceTimersByTimeAsync(1_000)
  expect(lane.openTurnId).toBe(current)
})
