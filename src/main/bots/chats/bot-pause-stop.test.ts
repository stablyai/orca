import { afterEach, expect, it } from 'vitest'
import { agentSessionConversationCommandFields } from '#shared/agent-session/conversation-context/agent-session-conversation-command'
import { envelope } from '../../external-conversations/external-conversation-chat'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_LOCATION,
  hostTestMessage,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { createTestParams } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-create.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { makeTestBot } from '../core/bot.test-fixture'
import { botPauseStopped, stopPausedBot } from './bot-pause-stop'
import { pausedBotOfChat, releaseHeldBotMail } from './bot-paused-mail'

const CHAT = '00000000-0000-4000-8000-0000000000a1'
let dispose: (() => Promise<void>) | undefined
afterEach(async () => {
  await dispose?.()
  dispose = undefined
})

async function pausableChat() {
  const bot = makeTestBot({ folderWorkspaceId: 'pip-home', chatSessionId: CHAT })
  const db = new OrchestrationDb(':memory:')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pausing reads only the bots, the workers and the mail redrive.
  const runtime = {
    parts: {
      bots: { records: { list: () => [bot] } },
      orchestration: { getOrchestrationDb: () => db },
      mail: { structuredSessionMail: { redrive: () => {} } }
    }
  } as unknown as OrcaRuntimeService
  const rig = await createQueuedMessageTestRig({
    sessionId: CHAT,
    location: {
      ...HOST_TEST_LOCATION,
      workspaceId: folderWorkspaceKey('pip-home'),
      workspaceKind: 'folder'
    },
    hostDeps: { chatPaused: (id, founding) => pausedBotOfChat(runtime, id, founding) !== null }
  })
  setStructuredAgentSessionHost(rig.host)
  dispose = async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    db.close()
  }
  return { bot, runtime, rig }
}

it('stops the running turn on pause and starts nothing until the bot is resumed', async () => {
  const { bot, runtime, rig } = await pausableChat()
  await rig.workingSend()
  const queued = rig.send('then this', 'queue-if-active')
  await queued.result
  expect(rig.cancelTurn).not.toHaveBeenCalled()

  bot.paused = true
  void stopPausedBot(runtime, bot)
  // What Resume waits for, so this Stop can't end what starts after it.
  await botPauseStopped(bot.id)
  expect(rig.cancelTurn).toHaveBeenCalledOnce()

  const fence = rig.store.getRecord(CHAT)!.lease.runtimeFence
  const typed = rig.send('and now this', undefined, { fence })
  expect(await typed.result).toMatchObject({
    ok: false,
    refusal: { code: 'agent_session_operation_invalid', details: { reason: 'botPaused' } }
  })
  expect(await rig.submission(typed.id, CHAT)).toBeUndefined()
  expect(await rig.resume()).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'botPaused' } }
  })
  expect(await rig.drafts(CHAT)).toEqual([{ messageId: queued.id, state: 'waiting' }])

  const fields = agentSessionConversationCommandFields('compact')
  expect(
    await rig.host.conversationCommand(QUEUED_RIG_CALLER, {
      envelope: envelope(
        rig.host,
        { sessionId: CHAT },
        'agentSession.conversationCommand',
        fields
      )!,
      command: 'compact',
      idle: true
    })
  ).toMatchObject({ ok: false, refusal: { details: { reason: 'botPaused' } } })

  bot.paused = false
  releaseHeldBotMail(runtime, bot)
  const again = rig.send('and now this', undefined, { fence })
  expect(await again.result).toMatchObject({ ok: true })
})

it('keeps the first message of a new chat as a waiting card when the pause lands as its tab opens', async () => {
  const { bot, rig } = await pausableChat()
  const id = '00000000-0000-4000-8000-0000000000a2'
  const firstMessage = { clientMessageId: hostTestOperationId(), body: hostTestMessage('Water') }
  const params = {
    ...createTestParams(firstMessage, {}, id),
    location: {
      ...HOST_TEST_LOCATION,
      workspaceId: folderWorkspaceKey('pip-home'),
      workspaceKind: 'folder' as const
    }
  }
  const created = await rig.host.create(QUEUED_RIG_CALLER, params, {
    firstMessage,
    publishTab: async () => {
      bot.paused = true
    }
  })
  expect(created).toMatchObject({ ok: true })
  await rig.host.collaboratorsForTests().conversationDelivery.loop.wake(id)
  expect(await rig.drafts(id)).toEqual([{ messageId: expect.any(String), state: 'waiting' }])
  expect(await rig.submission(firstMessage.clientMessageId, id)).toMatchObject({
    dispatchState: 'rejected'
  })
})
