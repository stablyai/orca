import { PassThrough, Writable } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { OPENCODE_REACTIVE_ACP_DIALECT } from '../acp-dialects/opencode-dialect'
import { opencodeTurnProbe } from '../acp-dialects/opencode-turn-probe'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'
import { carryOnKeptAcpAgent } from '../session/start/acp-kept-turn'
import type { InitializeResponse } from '../generated/acp-protocol.generated'
import { AcpSessionRuntime } from '../protocol/acp-session-runtime'
import { AcpAgentError } from '../transport/acp-errors'
import { AcpStructuredLane } from './acp-structured-lane'

const SESSION = 'ses_1'
const READY: InitializeResponse = {
  protocolVersion: 1,
  _meta: { steering: { supported: true } }
}
const idle = async (): Promise<unknown> => ({ outcome: 'promptRequired', reason: 'noRunningTurn' })
const busy = (): Promise<unknown> =>
  Promise.reject(new AcpAgentError(-32602, 'Invalid params', { field: 'prompt' }))

let lane: AcpStructuredLane
let answer: () => Promise<unknown> = idle
let ready: Promise<InitializeResponse>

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
  ready = Promise.resolve(READY)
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
      initialize: () => ready,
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
  // Four answers taking 4 s put the last question 4 s before the limit.
  for (let asked = 0; asked < 4; asked++) {
    const slow = Promise.withResolvers<unknown>()
    answer = () => slow.promise
    await vi.advanceTimersByTimeAsync(24_000)
    slow.resolve(busy())
  }
  await vi.advanceTimersByTimeAsync(0)
  answer = busy
  await vi.advanceTimersByTimeAsync(490_000)
  answer = () => new Promise(() => {})
  await vi.advanceTimersByTimeAsync(13_000)
  expect(lane.openTurnId).toBe(turn)

  await vi.advanceTimersByTimeAsync(1_000)
  expect(lane.openTurnId).toBeNull()
  expect(applied.mock.calls.flatMap(([events]) => events)).toContainEqual(
    expect.objectContaining({ type: 'turn.end', at: 590_000 })
  )
})

it.each([
  ['an accepted message', 1, async () => ({ outcome: 'injected' })],
  ['another error', 1, () => Promise.reject(new AcpAgentError(-32603, 'Internal error'))],
  ['no answer', 1, () => Promise.reject(new Error('timed out'))],
  ['a connection ready too late', 0, idle]
])('ends the turn and never asks again after %s', async (_name, asked, unexpected) => {
  await lane.agentTurn.probe?.()
  answer = vi.fn(unexpected)
  const late = Promise.withResolvers<InitializeResponse>()
  if (asked === 0) {
    ready = late.promise
  }
  say('Checking')
  await vi.advanceTimersByTimeAsync(26_000)
  expect(lane.openTurnId).toBeNull()

  late.resolve(READY)
  say('Another turn.', 'msg_2')
  expect(lane.openTurnId).not.toBeNull()
  await vi.advanceTimersByTimeAsync(21_000)
  expect(lane.openTurnId).toBeNull()
  expect(answer).toHaveBeenCalledTimes(asked)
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

it('keeps the connection open when a question times out mid-write', async () => {
  const input = new PassThrough()
  const output = new Writable({
    write(chunk, _encoding, written) {
      const { id, method } = JSON.parse(String(chunk))
      if (method !== '_session/steering') {
        const result = method === 'initialize' ? READY : { sessionId: SESSION }
        input.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
        written()
      }
    }
  })
  const runtime = new AcpSessionRuntime(input, output)
  await runtime.start({ cwd: '/workspace', mcpServers: [] })
  const answered = opencodeTurnProbe(runtime, SESSION)()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(await answered).toBe(false)
  expect(runtime.closed).toBe(false)
  runtime.close()
})
