import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import type { Bot } from '../../../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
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
import { botChatTakingMailNow } from '../bots-chats'
import { AUTOMATION_METHODS } from './automations'

const HOME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const THREAD = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const CLEARED_THREAD = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const NOW = Date.parse('2030-01-01T12:00:00.000Z')

type WaitParams = {
  once?: { by: number }
  callerSessionId?: string
  bot?: AutomationBotTarget
}

it('saves a caller-bound wait by the stable chat ID using only keyed record reads', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-automation-caller-chat-'))
  const db = new OrchestrationDb(':memory:')
  const bot: Pick<Bot, 'id' | 'folderWorkspaceId' | 'chatSessionId'> = {
    id: 'bot-1',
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
      ]
    })
    const store = await openTestAgentSessionRecordStore(directory)
    const listed = vi.spyOn(store, 'listConversations')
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
    expect(listed).toHaveBeenCalledTimes(0)
  } finally {
    setStructuredAgentSessionHost(null)
    db.close()
    await closeTestAgentSessionDatabase(directory)
    await rm(directory, { recursive: true, force: true })
  }
})
