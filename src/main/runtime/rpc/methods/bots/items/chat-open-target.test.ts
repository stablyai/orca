import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutomationRun } from '#shared/automations/history/automation-run'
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
const AUTO_RUN = createOrcaSessionId(() => '33333333-3333-4333-8333-333333333333')
const AUTO_RUN_CLEARED = createOrcaSessionId(() => '44444444-4444-4444-8444-444444444444')
const REGULAR_SIBLING = createOrcaSessionId(() => '55555555-5555-4555-8555-555555555555')

const BOT = makeTestBot({ id: 'bot-1', folderWorkspaceId: 'ws-1', chatSessionId: HOME_CHAT })
const WORKSPACE_ID = folderWorkspaceKey(BOT.folderWorkspaceId)
const OWNER_ACTOR = { kind: 'owner' } as const

const closers: (() => void)[] = []

afterEach(() => {
  setStructuredAgentSessionHost(null)
  closers.splice(0).forEach((close) => close())
})

function makeRecord(sessionId: string, clearedTo?: string) {
  const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
  return agentSessionConversationView({
    ...base,
    location: { ...base.location, workspaceId: WORKSPACE_ID },
    ...(clearedTo
      ? {
          conversationCommand: {
            command: 'clear' as const,
            phase: 'committed' as const,
            replacementSessionId: clearedTo
          }
        }
      : {})
  })
}

function setupHarness(options: {
  visibleTabs?: readonly string[]
  background?: readonly string[]
  clearedFrom?: Readonly<Record<string, string>>
  automationRuns?: readonly Partial<AutomationRun>[]
  recordedAutomationIds?: Readonly<Record<string, string>>
  threadChats?: readonly { sessionId: string; title: string | null }[]
}) {
  const items = BotItemsStore.open(':memory:')
  const db = new OrchestrationDb(':memory:')
  closers.push(
    () => items.dispose(),
    () => db.close()
  )

  const clearedFrom = options.clearedFrom ?? {}
  const recordList = [
    makeRecord(HOME_CHAT),
    makeRecord(ITEM_CHAT),
    makeRecord(AUTO_RUN, clearedFrom[AUTO_RUN]),
    makeRecord(AUTO_RUN_CLEARED),
    makeRecord(REGULAR_SIBLING)
  ]
  const records = new Map(recordList.map((record) => [record.sessionId, record]))
  const visible = new Set(options.visibleTabs ?? [HOME_CHAT, ITEM_CHAT])
  const background = new Set(options.background ?? [])

  const hostStore = {
    getConversation: (id: string) => records.get(id) ?? null,
    listConversations: () => recordList,
    getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [...visible] }),
    isSessionTabRetired: (id: string) => !visible.has(id),
    isSessionInBackground: (id: string) => background.has(id)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reach and tab checks read only these record-store fields.
  setStructuredAgentSessionHost({
    deps: { store: hostStore }
  } as unknown as StructuredAgentSessionHost)

  for (const [sessionId, automationId] of Object.entries(options.recordedAutomationIds ?? {})) {
    db.botConversationActsFor.recordBotConversationActsFor(sessionId, {
      actsFor: [{ kind: 'owner' }],
      automationId
    })
  }

  const rootOf = (id: string) => (id === AUTO_RUN_CLEARED ? AUTO_RUN : id)
  const automationRuns = options.automationRuns ?? []
  const botItems = new BotItemsHost({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads chatSource/chatRootOf/store only.
    workRuntime: { getOrchestrationDb: () => db } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes the in-memory store directly.
    db: { items: () => items as never, dispose: async () => {} },
    bots: () => [BOT],
    githubCache: () => ({ pr: {}, issue: {} }),
    automations: () => [],
    chatTitle: () => null,
    chatExists: () => true,
    chatRoot: rootOf,
    threadChats: () => options.threadChats ?? [],
    automationRunChat: (chatId) =>
      automationRuns.some((run) =>
        Boolean(run.chatSessionId && rootOf(run.chatSessionId) === chatId)
      ) || Boolean(db.botConversationActsFor.getBotConversationActsFor(chatId)?.automationId),
    notify: () => {},
    sendMail: async () => true
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bypass AppEnvironment lookup for in-memory store.
  vi.spyOn(botItems, 'store').mockReturnValue(items as never)

  const runtime = {
    bots: { assertEnabled: () => {}, list: () => [BOT] },
    botItems,
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    getOrchestrationDb: () => db,
    getExistingOrchestrationDb: () => db,
    listAutomationRuns: () => automationRuns,
    showAutomation: () => {
      throw new Error('not expected')
    },
    ensureStructuredAgentSessionHost: async () => {}
  }

  const call = async (itemUid: string) => {
    const params = CHAT_OPEN_TARGET.params.parse({ item: itemUid, answerForBot: BOT.id })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these runtime fields.
    return await CHAT_OPEN_TARGET.handler(params, { runtime } as unknown as RpcContext)
  }

  const seedNeedsYou = (args: {
    sourceKind: 'chat' | 'automation'
    ownerChatId?: string
    askingChatId: string
  }) => {
    const ownerChatId = args.ownerChatId ?? ITEM_CHAT
    const { uid } = items.add(
      {
        ownerBotId: BOT.id,
        chatId: ownerChatId,
        source: { kind: args.sourceKind, title: 'Chat' },
        title: 'Needs owner input',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: BOT.id, chatId: ownerChatId },
      1_000
    )
    items.set(
      uid,
      { status: 'needs_you', comment: 'Should I proceed?' },
      { kind: 'bot', botId: BOT.id, chatId: args.askingChatId },
      2_000
    )
    return uid
  }

  return { items, db, call, seedNeedsYou }
}

describe('bots.items.chatOpenTarget answer follow', () => {
  it('returns no chat for a tabless background automation run sibling recorded in acts-for', async () => {
    const h = setupHarness({
      visibleTabs: [HOME_CHAT, ITEM_CHAT],
      background: [AUTO_RUN],
      recordedAutomationIds: { [AUTO_RUN]: 'auto-1' }
    })
    const uid = h.seedNeedsYou({ sourceKind: 'chat', askingChatId: AUTO_RUN })

    expect((await h.call(uid)).answerSessionId).toBeUndefined()

    // Answer routing still resolves to the asking automation run chat.
    const item = h.items.get(uid)!
    expect(h.items.get(uid, BOT.id)).toEqual({ chatId: ITEM_CHAT, sibling: AUTO_RUN })
    h.items.ownerComment(uid, 'Go ahead', OWNER_ACTOR, [], 3_000, undefined, item.questionEvent!)
    const { mails } = h.items.owedMail(0)
    expect(mails.some((mail) => mail.askedByChatId === AUTO_RUN)).toBe(true)
  })

  it('returns no chat for a tabless background automation run sibling known only from automation run history', async () => {
    const h = setupHarness({
      visibleTabs: [HOME_CHAT, ITEM_CHAT],
      background: [AUTO_RUN],
      automationRuns: [{ id: 'run-1', chatSessionId: AUTO_RUN }]
    })
    const uid = h.seedNeedsYou({ sourceKind: 'chat', askingChatId: AUTO_RUN })

    expect((await h.call(uid)).answerSessionId).toBeUndefined()
  })

  it('checks the live /clear successor tab state when following an automation run sibling', async () => {
    const tabless = setupHarness({
      visibleTabs: [HOME_CHAT, ITEM_CHAT],
      background: [AUTO_RUN_CLEARED],
      clearedFrom: { [AUTO_RUN]: AUTO_RUN_CLEARED },
      recordedAutomationIds: { [AUTO_RUN]: 'auto-1' }
    })
    const tablessUid = tabless.seedNeedsYou({ sourceKind: 'chat', askingChatId: AUTO_RUN })
    expect((await tabless.call(tablessUid)).answerSessionId).toBeUndefined()

    const tabbed = setupHarness({
      visibleTabs: [HOME_CHAT, ITEM_CHAT, AUTO_RUN_CLEARED],
      clearedFrom: { [AUTO_RUN]: AUTO_RUN_CLEARED },
      recordedAutomationIds: { [AUTO_RUN]: 'auto-1' }
    })
    const tabbedUid = tabbed.seedNeedsYou({ sourceKind: 'chat', askingChatId: AUTO_RUN })
    expect(await tabbed.call(tabbedUid)).toEqual({ answerSessionId: AUTO_RUN_CLEARED })
  })

  it('does not fall back to item chat or Home when a tabless automation run sibling is skipped', async () => {
    const h = setupHarness({
      visibleTabs: [HOME_CHAT],
      background: [AUTO_RUN],
      recordedAutomationIds: { [AUTO_RUN]: 'auto-1' }
    })
    const uid = h.seedNeedsYou({ sourceKind: 'chat', askingChatId: AUTO_RUN })

    expect((await h.call(uid)).answerSessionId).toBeUndefined()
  })

  it('still follows the item’s own regular chat when it asked the question', async () => {
    const h = setupHarness({
      visibleTabs: [HOME_CHAT, ITEM_CHAT]
    })
    const uid = h.seedNeedsYou({ sourceKind: 'chat', askingChatId: ITEM_CHAT })

    expect(await h.call(uid)).toEqual({ answerSessionId: ITEM_CHAT })
  })

  it('still follows an automation run sibling that already has an open tab', async () => {
    const h = setupHarness({
      visibleTabs: [HOME_CHAT, ITEM_CHAT, AUTO_RUN],
      recordedAutomationIds: { [AUTO_RUN]: 'auto-1' }
    })
    const uid = h.seedNeedsYou({ sourceKind: 'chat', askingChatId: AUTO_RUN })

    expect(await h.call(uid)).toEqual({ answerSessionId: AUTO_RUN })
  })

  it('still follows a regular side chat sibling with or without an open tab', async () => {
    const background = setupHarness({
      visibleTabs: [HOME_CHAT, ITEM_CHAT],
      background: [REGULAR_SIBLING]
    })
    const bgUid = background.seedNeedsYou({ sourceKind: 'chat', askingChatId: REGULAR_SIBLING })
    expect(await background.call(bgUid)).toEqual({ answerSessionId: REGULAR_SIBLING })

    const tabbed = setupHarness({
      visibleTabs: [HOME_CHAT, ITEM_CHAT, REGULAR_SIBLING]
    })
    const tabUid = tabbed.seedNeedsYou({ sourceKind: 'chat', askingChatId: REGULAR_SIBLING })
    expect(await tabbed.call(tabUid)).toEqual({ answerSessionId: REGULAR_SIBLING })
  })

  it('returns no chat for a background side chat whose chatSource is automation because a run ran in it', async () => {
    const h = setupHarness({
      visibleTabs: [HOME_CHAT, ITEM_CHAT],
      background: [REGULAR_SIBLING],
      automationRuns: [{ id: 'run-side', chatSessionId: REGULAR_SIBLING }]
    })
    const uid = h.seedNeedsYou({ sourceKind: 'chat', askingChatId: REGULAR_SIBLING })

    expect((await h.call(uid)).answerSessionId).toBeUndefined()
  })

  it('still follows a tabless automation run adopted by a connector thread', async () => {
    const h = setupHarness({
      visibleTabs: [HOME_CHAT, ITEM_CHAT],
      background: [AUTO_RUN],
      recordedAutomationIds: { [AUTO_RUN]: 'auto-1' },
      threadChats: [{ sessionId: AUTO_RUN, title: 'Slack thread' }]
    })
    const uid = h.seedNeedsYou({ sourceKind: 'chat', askingChatId: AUTO_RUN })

    expect(await h.call(uid)).toEqual({ answerSessionId: AUTO_RUN })
  })

  it('still follows the Home Chat sibling even when a runs-in-home automation ran there', async () => {
    const h = setupHarness({
      visibleTabs: [ITEM_CHAT],
      background: [HOME_CHAT],
      automationRuns: [{ id: 'run-home', chatSessionId: HOME_CHAT }]
    })
    const uid = h.seedNeedsYou({ sourceKind: 'chat', askingChatId: HOME_CHAT })

    expect(await h.call(uid)).toEqual({ answerSessionId: HOME_CHAT })
  })

  it('returns empty for items whose own source kind is automation', async () => {
    const h = setupHarness({
      visibleTabs: [HOME_CHAT, ITEM_CHAT, AUTO_RUN],
      recordedAutomationIds: { [AUTO_RUN]: 'auto-1' }
    })
    const uid = h.seedNeedsYou({
      sourceKind: 'automation',
      ownerChatId: AUTO_RUN,
      askingChatId: ITEM_CHAT
    })

    expect(h.items.get(uid, BOT.id)).toBeNull()
    expect(await h.call(uid)).toEqual({})
  })
})
