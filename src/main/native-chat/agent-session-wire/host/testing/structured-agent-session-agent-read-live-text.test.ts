import { afterEach, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { StructuredAgentSessionLiveTextRows } from '../../journal-ingress/structured-agent-session-live-text-rows'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'

const ORIGIN = { id: expect.any(String), observedAt: expect.any(Number) }

let rig: QueuedMessageTestRig | undefined
let live: StructuredAgentSessionLiveTextRows | undefined

afterEach(async () => {
  live?.dispose()
  live = undefined
  await rig?.dispose()
  rig = undefined
})

const body = (value: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text: value }]
})
const identity = { provider: 'claude', sessionId: THREAD, uuid: 'streamed-reply' } as const

/** A running turn whose reply is saved with `saved` and streams on from the returned setter. */
async function streamingReply(
  saved: string,
  earlier?: string
): Promise<{
  chat: QueuedMessageTestRig
  stream: (next: string) => void
  events: ReturnType<QueuedMessageTestRig['providerEvents']>
}> {
  const chat = await createQueuedMessageTestRig({ agent: 'claude' })
  rig = chat
  const send = await chat.workingSend()
  await chat.settleAccepted(send, 'read-turn')
  const events = chat.providerEvents()
  if (earlier) {
    events.appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: 'earlier-output' },
      body(earlier),
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  }
  events.appendItem(
    { provider: 'claude', sessionId: THREAD, uuid: 'read-turn' },
    { kind: 'turn', turnId: 'read-turn', state: 'running' },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  let text = saved
  // Read the same in-memory reply as the visible chat, without changing its durable checkpoint.
  live = new StructuredAgentSessionLiveTextRows(
    events,
    (_key, maxLength) => (text.length <= maxLength ? text : undefined),
    (_key, value) => body(value)
  )
  events.appendItem(
    identity,
    body(text),
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE },
    live.committed('reply')
  )
  expect(await events.written!()).toEqual({ ok: true })
  return {
    chat,
    stream: (next) => {
      text = next
    },
    events
  }
}

it('reads a working reply between saves with no viewer attached, without flushing it', async () => {
  const text = 'The saved opening. The next paragraph is already visible.'
  const { chat, stream, events } = await streamingReply('The saved opening.')
  stream(text)
  expect(chat.host.collaboratorsForTests().subscribers.subscriberCount(SESSION)).toBe(0)
  expect(
    await chat.host.reads.agentReadPage(SESSION, { orcaSessionId: SESSION, limit: 1 })
  ).toEqual({
    entries: [{ kind: 'message', role: 'assistant', text, ...ORIGIN }],
    limited: true,
    nextCursor: expect.any(String),
    state: 'working'
  })
  expect((await chat.journal().reads.item(agentJournalItemKey(identity)))?.body).toEqual(
    body('The saved opening.')
  )

  events.appendItem(identity, body(text), { turnScope: AGENT_JOURNAL_THREAD_SCOPE })
  expect(await events.written!()).toEqual({ ok: true })
  live?.dispose()
  live = undefined
  expect(
    (await chat.host.reads.agentReadPage(SESSION, { orcaSessionId: SESSION, limit: 1 })).entries
  ).toEqual([{ kind: 'message', role: 'assistant', text, ...ORIGIN }])
})

it('reads live growth when the history window is nearly full of earlier output', async () => {
  // The tail window holds this output and the reply within its page budget, leaving less room
  // than the reply has streamed since its save.
  const { chat, stream } = await streamingReply('Opening.', 'o'.repeat(1800 * 1024))
  const text = `Opening. ${'n'.repeat(200 * 1024)}`
  stream(text)
  expect(
    (await chat.host.reads.agentReadPage(SESSION, { orcaSessionId: SESSION, limit: 1 })).entries
  ).toEqual([{ kind: 'message', role: 'assistant', text, ...ORIGIN }])
})
