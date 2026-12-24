// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  deferredCalls,
  flush,
  mocks,
  okSubmission,
  refusedSend,
  send,
  sendCalls,
  SESSION,
  target
} from '../session/structured/delivery/structured-agent-session-message-sender.test-fixture'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { noteStreamedTextRevision } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import {
  getStructuredAgentSessionPendingSends,
  subscribeToStructuredAgentSessionPendingSends
} from '../session/structured/delivery/structured-agent-session-pending-sends'
import { STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS } from '../session/structured/delivery/structured-agent-session-send-runtime'
import {
  resetStructuredAgentSessionSendsForTests,
  sendStructuredAgentSessionMessage
} from '../session/structured/delivery/structured-agent-session-message-sender'
import { noteStructuredAgentSessionFence } from '../session/structured/delivery/structured-agent-session-send-attempt'
import { useNativeChatFollowUps, type NativeChatFollowUpsInput } from './native-chat-follow-ups'

const row = (
  itemId: string,
  sequence: number,
  body: AgentJournalRenderItem['body'],
  revision = 1
): AgentJournalRenderItem => ({
  itemId,
  revision,
  sequence,
  observedAt: sequence,
  turnScope: { kind: 'turn', turnItemId: 'turn' },
  body
})
const words = (role: 'assistant' | 'user', text: string): AgentJournalRenderItem['body'] => ({
  kind: 'message',
  role,
  blocks: [{ type: 'text', text }]
})
const turn = row('turn', 1, {
  kind: 'turn',
  turnId: 'turn',
  state: 'completed',
  outcome: 'success'
})
const progress = row('progress', 2, words('assistant', 'Looking.'))
const reply = row('reply', 3, words('assistant', 'Done.'), 4)
const source = { sessionId: SESSION, itemId: 'reply', revision: 4 }

const onError = vi.fn()
let unwatch = () => {}
const transport: NativeChatFollowUpsInput['transport'] = {
  send: (text, _attachments, request) => {
    const sent = sendStructuredAgentSessionMessage({ sessionId: SESSION, target, text, ...request })
    if (sent && request?.onSettled) {
      void sent.outcome.then(request.onSettled)
    }
    return sent !== null
  },
  onError,
  runtime: 'local'
}
const idle: NativeChatFollowUpsInput = {
  pane: { agent: 'claude', sessionId: SESSION },
  readOnly: false,
  transport,
  focusComposer: () => {},
  controller: {
    liveJournalItems: [turn, progress, reply],
    submissions: [],
    latestTurn: null,
    historyWindow: { shown: false },
    readCurrent: true,
    isWorking: false,
    prompts: [],
    pending: [],
    queuedMessages: { cards: [], agentMail: [] }
  }
}
const chat = (
  controller: Partial<NativeChatFollowUpsInput['controller']> = {},
  over: Partial<NativeChatFollowUpsInput> = {}
): NativeChatFollowUpsInput => ({
  ...idle,
  ...over,
  controller: { ...idle.controller, ...controller }
})
const open = (input = chat()) =>
  renderHook((props: NativeChatFollowUpsInput) => useNativeChatFollowUps(props), {
    initialProps: input
  })

beforeEach(() => {
  vi.useFakeTimers()
  mocks.call.mockReset()
  mocks.handBack.mockClear()
  onError.mockClear()
  noteStructuredAgentSessionFence(SESSION, 4)
  // The open chat watches its sends, which keeps one until its row arrives.
  unwatch = subscribeToStructuredAgentSessionPendingSends(SESSION, () => {})
})
afterEach(() => {
  unwatch()
  resetStructuredAgentSessionSendsForTests()
  vi.useRealTimers()
})

it('offers the finished reply and sends one prompt however often it is pressed', async () => {
  const calls = deferredCalls()
  const { result } = open()
  expect(result.current.reply).toEqual({ itemId: 'reply', revision: 4 })
  result.current.send(source, 'Review the plan.')
  result.current.send(source, 'Review the plan.')
  result.current.send(source, 'Write the draft.')
  await flush()
  expect(sendCalls()).toBe(1)
  expect(mocks.call.mock.calls[0]?.[2]).toMatchObject({
    body: { blocks: [{ type: 'text', text: 'Review the plan.' }] }
  })
  // Taken by the host, but its row is not here yet: the reply still looks like the newest one.
  const id = getStructuredAgentSessionPendingSends(SESSION)[0]!.clientMessageId
  calls[0]!.resolve(okSubmission(id, 'accepted'))
  await flush()
  result.current.send(source, 'Write the draft.')
  await flush()
  expect(sendCalls()).toBe(1)
})

it('sends nothing more while it is unknown whether the host has the message', async () => {
  deferredCalls()
  const { result } = open()
  result.current.send(source, 'Review the plan.')
  await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS)
  result.current.send(source, 'Review the plan.')
  await flush()
  expect(sendCalls()).toBe(1)
})

it('says a refused prompt was not sent, keeps it out of the draft, and can send it again', async () => {
  const calls = deferredCalls()
  const { result } = open()
  result.current.send(source, 'Review the plan.')
  await flush()
  calls[0]!.resolve(refusedSend)
  await flush()
  expect(onError).toHaveBeenLastCalledWith(expect.any(String))
  expect(mocks.handBack).not.toHaveBeenCalled()
  result.current.send(source, 'Review the plan.')
  await flush()
  expect(sendCalls()).toBe(2)
})

it('sends nothing behind a composer message that has just gone out', async () => {
  deferredCalls()
  const { result } = open()
  send('typed')
  result.current.send(source, 'Review the plan.')
  await flush()
  expect(sendCalls()).toBe(1)
})

it('offers the reply as last saved, though only its text changed', () => {
  const saved = [turn, progress, { ...reply, revision: 5, body: words('assistant', 'Done now.') }]
  noteStreamedTextRevision(saved, idle.controller.liveJournalItems)
  expect(open(chat({ liveJournalItems: saved })).result.current.reply?.revision).toBe(5)
})

const items = idle.controller.liveJournalItems
it.each<[string, NativeChatFollowUpsInput]>([
  ['another chat is open', chat({}, { pane: { agent: 'claude', sessionId: 'session-2' } })],
  ['the reply was revised', chat({ liveJournalItems: [turn, { ...reply, revision: 5 }] })],
  [
    'a newer message is in the chat',
    chat({
      liveJournalItems: [
        ...items,
        { ...row('next', 4, words('user', 'Next')), turnScope: undefined }
      ]
    })
  ],
  [
    'the turn was stopped',
    chat({
      liveJournalItems: [
        row('turn', 1, { kind: 'turn', turnId: 'turn', state: 'interrupted' }),
        reply
      ]
    })
  ],
  [
    'the turn failed',
    chat({
      liveJournalItems: [
        row('turn', 1, { kind: 'turn', turnId: 'turn', state: 'completed', outcome: 'failure' }),
        reply
      ]
    })
  ],
  ['an older part of the chat is showing', chat({ historyWindow: { shown: true } })],
  ['the chat is behind its host', chat({ readCurrent: false })],
  ['the agent is working', chat({ isWorking: true })],
  ['a question or approval waits', chat({ prompts: [{}] })],
  ['a message is queued', chat({ queuedMessages: { cards: [{}], agentMail: [] } })],
  ['the chat turned out to be read-only here', chat({}, { readOnly: true })],
  ['the host takes no messages', chat({}, { transport: { ...transport, sendBlockedReason: 'x' } })]
])('sends nothing when, since the buttons were drawn, %s', async (_name, now) => {
  deferredCalls()
  const { result, rerender } = open()
  const pressed = result.current.send
  act(() => rerender(now))
  pressed(source, 'Review the plan.')
  await flush()
  expect(sendCalls()).toBe(0)
})
