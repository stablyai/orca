import { afterEach, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../shared/native-chat/input/questions/codex-async-question-input'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ExternalConversationHost } from './external-conversation-host'
import { ExternalConversationSeam } from './external-conversation-seam'

const THREAD = { source: 'slack' as const, externalId: 'T1:C1:1700.1:U1' }

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

/** A real host just restarted, its chat unopened, with one open question in the journal. */
async function restartedWithOpenQuestion() {
  const rig = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
  cleanups.push(rig.dispose)
  await rig.settleAccepted(await rig.workingSend(), 'turn-1')
  rig.providerEvents().appendItem(
    { provider: 'claude', sessionId: HOST_TEST_THREAD, uuid: 'ask-1' },
    {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'tool-call',
          name: CODEX_ASYNC_QUESTION_TOOL,
          callId: 'call-1',
          input: { questions: [{ title: 'Which color?', options: ['Red', 'Blue'] }] }
        }
      ]
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await rig.host.flushStreamedEvents(SESSION)
  await rig.crashRestartHostFromDisk()

  const workspace = {
    externalConversations: [
      {
        ...THREAD,
        sessionId: SESSION,
        agent: 'claude' as const,
        paneKey: chatPaneKey(SESSION),
        createdAt: 1
      }
    ]
  }
  const db = new OrchestrationDb(':memory:')
  cleanups.push(() => db.close())
  const seam = new ExternalConversationSeam({
    store: {
      getWorktreeMeta: (id) => (id === 'wt' ? workspace : undefined),
      setWorktreeMeta: () => {},
      getRepos: () => [],
      getAllWorktreeMeta: () => ({ wt: workspace })
    },
    receipts: new DeliveryReceipts(() => db),
    onWorkspaceRemoved: () => () => {},
    readHookRow: () => null,
    onAgentPaneChange: () => () => {}
  })
  cleanups.push(() => seam.dispose('connectors_disabled'))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real host is what runtimeChatHost hands the seam.
  const chat = rig.host as unknown as ConversationChat
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a link without a bot reads only the chat host.
  const host = {
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} }
  } as unknown as ExternalConversationHost
  const question = (await seam.openAsyncQuestion(host, THREAD))!
  const answer = (optionId: string, deliveryId: string) =>
    seam.answer(host, THREAD, question.itemId, optionId, { deliveryId })
  const answersInChat = async () => {
    const page = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
    if (!page.ok) {
      throw new Error('history refused')
    }
    const sent = page.page.items.filter(
      ({ body }) => body.kind === 'message' && body.role === 'user'
    )
    // The first message opened the chat; a second answer would wait as a queued one.
    return sent.length - 1 + (page.page.queuedMessages?.length ?? 0)
  }
  return { seam, answer, answersInChat }
}

const ONE_TAKEN = [{ outcome: 'accepted' }, { outcome: 'refused', reason: 'prompt_not_pending' }]

it('gives the chat one of two answers that arrive together', async () => {
  const { answer, answersInChat } = await restartedWithOpenQuestion()
  expect(await Promise.all([answer('1', 'first'), answer('2', 'retry')])).toEqual(ONE_TAKEN)
  expect(await answersInChat()).toBe(1)
})

it('refuses a second answer while the first is still opening the chat', async () => {
  const { seam, answer, answersInChat } = await restartedWithOpenQuestion()
  const first = answer('1', 'first')
  await eventually(() => expect(seam.receipts.known(THREAD, 'first')).toBe(true))
  expect(await Promise.all([first, answer('2', 'retry')])).toEqual(ONE_TAKEN)
  expect(await answersInChat()).toBe(1)
})
