import { expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { hostTestOperationId } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  CHAT,
  liveTurn
} from '../../runtime/agent-conversations/agent-conversation-send-wait-turns.test-fixture'
import { readPluginChatQueue, watchPluginChatQueues } from './plugin-chat-queue'

it('reports committed reorders without sending text and drops a read that lost access', async () => {
  let member = true
  const chat = await createQueuedMessageTestRig({
    sessionId: CHAT,
    hostDeps: { sessionMembershipCurrent: () => member }
  })
  const events: unknown[] = []
  const stop = watchPluginChatQueues({
    wantsEvent: (name) => name === 'chat.queue.changed',
    emitEvent: (name, payload) => events.push({ name, payload })
  })
  const read = () => readPluginChatQueue({ ensureStructuredAgentSessionHost: async () => {} }, CHAT)
  try {
    setStructuredAgentSessionHost(chat.host)
    await chat.store.setSessionTabVisibility(CHAT, true)
    await liveTurn(chat, 'active')
    expect(events).toEqual([])
    const first = chat.send('one', 'queue-if-active')
    await first.result
    const second = chat.send('two', 'queue-if-active')
    await second.result
    const before = await read()
    expect(before.messages.map((message) => message.text)).toEqual(['one', 'two'])
    expect(before.messages[0].enqueuedAt).toEqual(expect.any(Number))
    events.length = 0
    const fields = { messageId: second.id, beforeMessageId: first.id }
    await chat.host.queuedMessageMove(QUEUED_RIG_CALLER, {
      ...fields,
      envelope: chat.envelope(fields, 'agentSession.queuedMessageMove', hostTestOperationId())
    })
    expect(events).toEqual([{ name: 'chat.queue.changed', payload: { orcaSessionId: CHAT } }])
    expect((await read()).messages).toEqual([before.messages[1], before.messages[0]])

    const pending = read()
    member = false
    await expect(pending).rejects.toThrow()
    events.length = 0
    expect(await chat.deleteQueued(first.id)).toMatchObject({ ok: true })
    expect(events).toEqual([])
    member = true
    expect((await read()).messages).toEqual([before.messages[1]])
  } finally {
    stop()
    setStructuredAgentSessionHost(null)
    await chat.dispose()
  }
})
