import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import type { Bot } from '../../../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { botAutomationSessions } from '../../../../bots/bot-automation-sessions'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { agentSessionRecordFixture } from '../../../../native-chat/testing/agent-session-record-test-fixture'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../agent-session/records/agent-session-record-store-test-harness'
import { seedTestAgentSessionRecordStore } from '../../../agent-session/records/agent-session-record-store-persistence.test-fixture'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { botChatTakingMail, botChatTakingMailNow } from '../bots-chats'
import { AUTOMATION_METHODS } from './automations'

const HOME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const THREAD = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const CLEARED_THREAD = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const NOW = Date.parse('2030-01-01T12:00:00.000Z')

type WaitParams = {
  runsInDefault?: true
  once?: { by: number }
  callerSessionId?: string
  bot?: AutomationBotTarget
}

it('saves a caller-bound wait by the stable chat ID using only keyed record reads', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-automation-caller-chat-'))
  const db = new OrchestrationDb(':memory:')
  const bot: Pick<Bot, 'id' | 'name' | 'folderWorkspaceId' | 'chatSessionId'> = {
    id: 'bot-1',
    name: 'ranger',
    folderWorkspaceId: 'bot-home',
    chatSessionId: HOME
  }
  const location = { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) }
  try {
    await seedTestAgentSessionRecordStore(directory, {
      records: [
        agentSessionRecordFixture({ sessionId: HOME, location }),
        agentSessionRecordFixture({
          sessionId: THREAD,
          location,
          conversationCommand: {
            command: 'clear',
            phase: 'committed',
            state: 'completed',
            replacementSessionId: CLEARED_THREAD,
            operationId: 'test-clear',
            callerKey: 'test'
          }
        }),
        agentSessionRecordFixture({ sessionId: CLEARED_THREAD, location })
      ],
      sessionTabs: [
        { tabId: 'tab-home', sessionId: HOME },
        { tabId: 'tab-thread', sessionId: CLEARED_THREAD }
      ]
    })
    const store = await openTestAgentSessionRecordStore(directory)
    const listed = vi.spyOn(store, 'listConversations')
    const listedCleared = vi.spyOn(store, 'listClearedFrom')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The host exposes the real record store and skips writing the saved card.
    const host = {
      deps: { store },
      captureAgentStartDestination: () => null
    } as unknown as StructuredAgentSessionHost
    setStructuredAgentSessionHost(host)
    const runtimeFields = {
      bots: { list: () => [bot] },
      getRuntimeId: () => 'test-runtime',
      ensureStructuredAgentSessionHost: async () => {},
      getOrchestrationDb: () => db,
      getExistingOrchestrationDb: () => db,
      getExternalConversationSeam: () => ({
        conversationTurn: (_host: unknown, id: string) => id === CLEARED_THREAD
      }),
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      createAutomation: async (input: { bot: AutomationBotTarget }) => ({ ...input, id: 'wait-1' })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The RPC saves through createAutomation and reads the chat host above.
    const runtime = runtimeFields as unknown as OrcaRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })
    const target = { botId: bot.id, runsIn: 'chat', resultsTo: 'chat' } as const
    const send = (params: WaitParams) =>
      dispatcher.dispatch({
        id: 'request',
        authToken: 'test',
        method: 'automation.create',
        params: {
          name: 'Wait for the PR',
          prompt: 'Read the PR state',
          agentId: 'claude',
          workspaceMode: 'existing',
          rrule: 'FREQ=DAILY',
          dtstart: NOW,
          callerSessionId: CLEARED_THREAD,
          bot: target,
          ...params
        }
      })
    const once = { by: NOW + 3600_000 }
    const at = (botTarget: AutomationBotTarget) => ({
      ok: true,
      result: { automation: { bot: botTarget } }
    })

    // Covers an older CLI that supplied no runsInDefault marker for explicit chat.
    expect(await send({ once })).toMatchObject(
      at({
        ...target,
        chat: { sessionId: THREAD, homeIfGone: true, toConversation: true }
      })
    )
    // The same durable ID follows /clear even with the pre-change mail-admission contract.
    expect(botChatTakingMailNow(runtime, bot, THREAD)?.sessionId).toBe(CLEARED_THREAD)
    expect(botChatTakingMailNow(runtime, bot, CLEARED_THREAD)).toBeNull()
    expect(await send({ once, callerSessionId: HOME })).toMatchObject(at(target))
    expect(await send({ once, bot: { ...target, runsIn: 'new' } })).toMatchObject(
      at({ ...target, runsIn: 'new' })
    )
    expect(await send({ once, bot: { ...target, chat: { sessionId: HOME } } })).toMatchObject(
      at({ ...target, chat: { sessionId: HOME } })
    )
    expect(await send({})).toMatchObject(at(target))
    // A recurring automation moves into the chat that made it, unless each run lists its own chat.
    const nowhere: AutomationBotTarget = { ...target, runsIn: 'new', resultsTo: 'none' }
    expect(await send({ runsInDefault: true, bot: nowhere })).toMatchObject(
      at({ ...nowhere, runsIn: 'chat' })
    )
    const newChat = { ...nowhere, showRunChat: true }
    expect(await send({ runsInDefault: true, bot: newChat })).toMatchObject(at(newChat))
    expect(listed).toHaveBeenCalledTimes(0)
    expect(listedCleared).toHaveBeenCalledTimes(0)

    // Fire-time delivery resolves the live /clear successor, and falls back to Home dropping thread routing when closed.
    const sendToSession = vi.fn(async (_botId: string, sessionId: string) => ({
      sessionId,
      outcome: {
        kind: 'sent' as const,
        clientMessageId: 'msg-1',
        commandFingerprint: 'fp-1',
        submission: undefined
      },
      fingerprint: 'fp-1'
    }))
    const sendToChat = vi.fn(async () => ({
      sessionId: HOME,
      outcome: {
        kind: 'sent' as const,
        clientMessageId: 'msg-2',
        commandFingerprint: 'fp-2',
        submission: undefined
      },
      fingerprint: 'fp-2'
    }))
    const sessions = botAutomationSessions({
      chats: { sendToSession, sendToChat },
      chatTakingMail: (targetBot, chatId) => botChatTakingMail(runtime, targetBot, chatId),
      startSession: async () => HOME,
      homeOf: () => 'owner',
      sendToGroupRoom: async () => {
        throw new Error('unexpected group room send')
      }
    })
    const automation = {
      id: 'wait-1',
      name: 'Wait for the PR',
      enabled: true,
      nextRunAt: NOW + 3600_000,
      updatedAt: NOW,
      dtstart: NOW,
      rrule: 'FREQ=DAILY',
      workspaceId: location.workspaceId
    }
    const run = {
      automationRun: {
        runId: 'run-1',
        automation,
        trigger: 'event' as const,
        toConversation: true as const,
        instructionsLength: 17
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sendToBotChat only reads id, name, folderWorkspaceId, and chatSessionId.
    const fullBot = bot as unknown as Bot
    await sessions.sendToBotChat(fullBot, THREAD, 'CI finished', run, 'owner')
    expect(sendToSession).toHaveBeenCalledWith(bot.id, CLEARED_THREAD, 'CI finished', run)

    await store.setSessionTabVisibility(CLEARED_THREAD, false)
    await sessions.sendToBotChat(fullBot, THREAD, 'CI finished', run, 'owner')
    expect(sendToChat).toHaveBeenCalledWith(bot.id, 'owner', 'CI finished', undefined, {
      automationRun: {
        runId: 'run-1',
        automation,
        trigger: 'event',
        instructionsLength: 17
      }
    })
    expect(listed).toHaveBeenCalledTimes(0)
    expect(listedCleared).toHaveBeenCalledTimes(0)
  } finally {
    setStructuredAgentSessionHost(null)
    db.close()
    await closeTestAgentSessionDatabase(directory)
    await rm(directory, { recursive: true, force: true })
  }
})
