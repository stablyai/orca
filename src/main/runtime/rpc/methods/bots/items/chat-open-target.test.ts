import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../../../../bots/core/bot.test-fixture'
import { BotItemsHost } from '../../../../../bots/items/bot-items-runtime'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { RpcContext } from '../../../core'
import { CHAT_OPEN_TARGET } from './chat-open-target'

const HOME_CHAT = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
const ITEM_CHAT = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')
const RUN_CHAT = createOrcaSessionId(() => '33333333-3333-4333-8333-333333333333')
const SIDE_CHAT = createOrcaSessionId(() => '55555555-5555-4555-8555-555555555555')

const BOT = makeTestBot({ id: 'bot-1', folderWorkspaceId: 'ws-1', chatSessionId: HOME_CHAT })

const closers: (() => void)[] = []

afterEach(() => {
  setStructuredAgentSessionHost(null)
  closers.splice(0).forEach((close) => close())
})

function chatRecord(sessionId: string) {
  const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
  const workspaceId = folderWorkspaceKey(BOT.folderWorkspaceId)
  return agentSessionConversationView({ ...base, location: { ...base.location, workspaceId } })
}

/** An item of ITEM_CHAT whose question `asker` asked; only `tabs` have an open tab. */
function askFrom(asker: string, tabs: readonly string[]) {
  const items = BotItemsStore.open(':memory:')
  const db = new OrchestrationDb(':memory:')
  closers.push(
    () => items.dispose(),
    () => db.close()
  )
  db.botConversationActsFor.recordBotConversationActsFor(RUN_CHAT, {
    actsFor: [{ kind: 'owner' }],
    automationId: 'recurring'
  })
  const records = [HOME_CHAT, ITEM_CHAT, RUN_CHAT, SIDE_CHAT].map(chatRecord)
  const store = {
    getConversation: (id: string) => records.find((record) => record.sessionId === id) ?? null,
    listConversations: () => records,
    isSessionTabRetired: (id: string) => !tabs.includes(id),
    isSessionInBackground: (id: string) => !tabs.includes(id)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reach and tab checks read only these record-store fields.
  setStructuredAgentSessionHost({ deps: { store } } as unknown as StructuredAgentSessionHost)

  const botItems = new BotItemsHost({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler never reads it.
    workRuntime: {
      parts: { orchestration: { getOrchestrationDb: () => db } }
    } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the in-memory store stands in below.
    db: { items: () => items as never, dispose: async () => {} },
    bots: () => [BOT],
    githubCache: () => ({ pr: {}, issue: {} }),
    automations: () => [],
    chatTitle: () => null,
    chatExists: () => true,
    chatRoot: (id) => id,
    threadChats: () => [],
    automationRunChat: (id) => id === RUN_CHAT || id === SIDE_CHAT,
    notify: () => {},
    sendMail: async () => true
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store the worker client would proxy to.
  vi.spyOn(botItems, 'store').mockReturnValue(items as never)

  const owner = { kind: 'bot', botId: BOT.id, chatId: ITEM_CHAT } as const
  const source = { kind: 'chat', title: 'Chat' } as const
  const { uid } = items.add(
    { ownerBotId: BOT.id, chatId: ITEM_CHAT, source, title: 'Item', status: 'working', links: [] },
    owner,
    1_000
  )
  const ask = { status: 'needs_you', comment: 'Should I proceed?' } as const
  items.set(uid, ask, { ...owner, chatId: asker }, 2_000)

  const runtime = {
    parts: {
      commands: {
        automations: {
          listRuns: () => [{ automationId: 'wait', chatSessionId: SIDE_CHAT }],
          show: () => ({ bot: { botId: BOT.id, runsIn: 'chat' } })
        }
      },
      bots: {
        botItems,
        lookAround: { botOfLook: () => null, botOfReplyOnly: () => null },
        records: { assertEnabled: () => {}, list: () => [BOT] }
      },
      orchestration: {
        getOrchestrationDb: () => db,
        getExistingOrchestrationDb: () => db
      },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} }
    }
  }
  const open = async () => {
    const params = CHAT_OPEN_TARGET.params.parse({ item: uid, answerForBot: BOT.id })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these runtime fields.
    return CHAT_OPEN_TARGET.handler(params, { runtime } as unknown as RpcContext)
  }
  return { items, uid, open }
}

describe('bots.items.chatOpenTarget for an answer', () => {
  it('opens no chat for an automation run without a tab, whose answer still goes to it', async () => {
    const { items, uid, open } = askFrom(RUN_CHAT, [HOME_CHAT, ITEM_CHAT])

    expect(await open()).toEqual({ answerSessionId: undefined })

    const question = items.get(uid)!.questionEvent!
    items.ownerComment(uid, 'Go ahead', { kind: 'owner' }, [], 3_000, undefined, question)
    expect(items.owedMail(0).mails.map((mail) => mail.askedByChatId)).toContain(RUN_CHAT)
  })

  it('follows an automation run that has a tab, and a side chat a wait ran in without one', async () => {
    const run = askFrom(RUN_CHAT, [HOME_CHAT, ITEM_CHAT, RUN_CHAT])
    expect(await run.open()).toEqual({ answerSessionId: RUN_CHAT })

    const side = askFrom(SIDE_CHAT, [HOME_CHAT, ITEM_CHAT])
    expect(await side.open()).toEqual({ answerSessionId: SIDE_CHAT })
  })
})
