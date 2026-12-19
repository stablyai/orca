import { afterEach, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { restartChatAgent } from './structured-agent-session-restart-chat-agent'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

const child = (chat: QueuedMessageTestRig) =>
  chat.host.collaboratorsForTests().sessions.get(SESSION)?.child ?? null

/** A Claude chat whose one finished turn left its agent idle with nothing owed. */
async function idleChat(): Promise<QueuedMessageTestRig> {
  const chat = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
  rig = chat
  await chat.settleAccepted(await chat.workingSend(), 'one')
  await eventually(() => {
    const { conversationDelivery, sessions } = chat.host.collaboratorsForTests()
    expect(conversationDelivery.loop.isRunning(SESSION)).toBe(false)
    expect(sessions.get(SESSION)?.activityRead).toBeUndefined()
  })
  return chat
}

it('stops an idle chat agent so the next message starts a new one on the same conversation', async () => {
  const chat = await idleChat()
  const conversation = chat.store.getRecord(SESSION)?.providerHandleChain.at(-1)?.handle
  expect(child(chat)).not.toBeNull()

  expect(await restartChatAgent(chat.host, SESSION)).toBe('stopped')
  expect(child(chat)).toBeNull()

  const starts = chat.starts.mock.calls.length
  const { id, result } = chat.send('and then?', undefined, {
    fence: chat.store.getConversation(SESSION)!.currentFence
  })
  expect(await result).toMatchObject({ ok: true })
  await eventually(async () => expect((await chat.submission(id))?.handedOverAt).toBeDefined())
  expect(chat.starts.mock.calls.length).toBe(starts + 1)
  expect(chat.store.getRecord(SESSION)?.providerHandleChain.at(-1)?.handle).toEqual(conversation)
})

it('keeps an agent whose turn is still open, and reports the chat as busy', async () => {
  const chat = await idleChat()
  await chat.workingSend()
  chat
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: 'working' },
      { kind: 'turn', turnId: 'working', state: 'running' },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await chat.host.flushStreamedEvents(SESSION)
  const running = child(chat)

  expect(await restartChatAgent(chat.host, SESSION)).toBe('busy')
  // Nothing was stopped: the same agent, still open, will carry the turn it owes.
  expect(child(chat)).toBe(running)
  expect(running?.close).toBeUndefined()
  expect(chat.closeSession).not.toHaveBeenCalled()
})
