import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { listBotChats } from '../runtime/rpc/methods/bots-chats'
import { SendParams } from '../runtime/rpc/methods/orchestration/messaging/send-params'
import { overlayBotChats } from './chat-tree/bot-chat-tree-overlay'
import type { BotChatBaseChat, BotChatInputs } from './chat-tree/bot-chat-tree-base'
import { resolveBotChatParentForNewChat, setBotChatParentOnRequest } from './bot-chat-parent'
import * as sessionLineage from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

const ID_HOME = '00000000-0000-4000-8000-000000000001'
const ID_PARENT = '00000000-0000-4000-8000-000000000002'
const ID_CHILD_A = '00000000-0000-4000-8000-000000000003'
const ID_CHILD_B = '00000000-0000-4000-8000-000000000004'
const ID_CHILD_A_CLEARED = '00000000-0000-4000-8000-000000000005'
const ID_OTHER_BOT_CHAT = '00000000-0000-4000-8000-000000000009'

const NO_BACKGROUND_RUNS = {
  botOfLook: () => null,
  botOfTidyUp: () => null
}

function makeBot(id: string, name: string, folderWorkspaceId: string, homeId: string): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: homeId,
    createdAt: 1,
    updatedAt: 1
  }
}

function makeRecord(
  sessionId: string,
  folderWorkspaceId: string,
  conversationName: string,
  extra: Partial<AgentSessionConversationView> = {}
): AgentSessionConversationView {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AgentSessionConversationView fixture containing only fields read by parent resolution and listing
  return {
    sessionId,
    provider: 'claude',
    location: { kind: 'folder', workspaceId: folderWorkspaceKey(folderWorkspaceId) },
    conversationName,
    createdAt: 1000,
    updatedAt: 2000,
    providerHandleChain: [{ handle: `prov-${sessionId}`, at: 1000 }],
    ...extra
  } as AgentSessionConversationView
}

describe('bot chat parent-child hierarchy (db, validation, list & tree)', () => {
  let tmpDir: string | undefined
  let db: OrchestrationDb | undefined

  afterEach(() => {
    vi.restoreAllMocks()
    db?.close()
    db = undefined
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true })
      tmpDir = undefined
    }
  })

  function openDb(): OrchestrationDb {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-parent-'))
    db = new OrchestrationDb(join(tmpDir, 'orchestration.db'))
    return db
  }

  function mockRecordStore(
    records: AgentSessionConversationView[],
    clearedFrom = new Map<string, string>()
  ) {
    const byId = new Map(records.map((r) => [r.sessionId, r]))
    const reader: sessionLineage.AgentSessionRecordReader = {
      getRecord: (id) => byId.get(id) ?? null,
      listRecords: () => records,
      listRecordsInWorkspace: (ws) => records.filter((r) => r.location.workspaceId === ws),
      listClearedFrom: (id) => {
        const prior = clearedFrom.get(id)
        return prior ? [prior] : []
      }
    }
    vi.spyOn(sessionLineage, 'readAgentSessionRecordStore').mockReturnValue(reader)
    return reader
  }

  it('persists, lists, clears, and deletes bot chat parents in OrchestrationDb', () => {
    const database = openDb()
    database.botChatParents.setBotChatParent('bot-1', ID_CHILD_A, ID_PARENT)
    database.botChatParents.setBotChatParent('bot-1', ID_CHILD_B, ID_PARENT)

    expect([...database.botChatParents.listBotChatParentsForBot('bot-1').entries()]).toEqual([
      [ID_CHILD_A, ID_PARENT],
      [ID_CHILD_B, ID_PARENT]
    ])
    expect([
      ...database.botChatParents.listBotChatParentsByChatIds([ID_CHILD_A, ID_PARENT]).entries()
    ]).toEqual([[ID_CHILD_A, ID_PARENT]])

    database.botChatParents.setBotChatParent('bot-1', ID_CHILD_A, null)
    expect([...database.botChatParents.listBotChatParentsForBot('bot-1').entries()]).toEqual([
      [ID_CHILD_B, ID_PARENT]
    ])

    expect(database.botChatParents.deleteBotChatParentsForBot('bot-1')).toBe(1)
    expect(database.botChatParents.listBotChatParentsForBot('bot-1').size).toBe(0)
  })

  it('enforces self, cycle, cross-bot, Home Chat, and missing-parent guards in setBotChatParentOnRequest', async () => {
    const database = openDb()
    const botA = makeBot('bot-a', 'Planner Bot', 'fw-a', ID_HOME)
    const records = [
      makeRecord(ID_HOME, 'fw-a', 'Home Chat'),
      makeRecord(ID_PARENT, 'fw-a', 'Release Planning'),
      makeRecord(ID_CHILD_A, 'fw-a', 'API Docs Update'),
      makeRecord(ID_CHILD_A_CLEARED, 'fw-a', 'API Docs Update'),
      makeRecord(ID_CHILD_B, 'fw-a', 'HTTP Routing Fix'),
      makeRecord(ID_OTHER_BOT_CHAT, 'fw-b', 'Other Bot Chat')
    ]
    mockRecordStore(records, new Map([[ID_CHILD_A_CLEARED, ID_CHILD_A]]))

    const notifyBotsChanged = vi.fn()
    const runtime = {
      ensureStructuredAgentSessionHost: async () => undefined,
      getOrchestrationDb: () => database,
      lookAround: NO_BACKGROUND_RUNS,
      notifyBotsChanged
    }

    // Valid nest (using chat: prefix and cleared successor resolves to canonical root).
    const res1 = await setBotChatParentOnRequest(
      runtime,
      botA,
      `chat:${ID_CHILD_A_CLEARED}`,
      `chat:${ID_PARENT}`
    )
    expect(res1).toEqual({ bot: 'Planner Bot', chatId: ID_CHILD_A, parentChatId: ID_PARENT })
    expect(notifyBotsChanged).toHaveBeenCalledWith({ botIds: ['bot-a'], kinds: ['chats'] })

    // Nested child under another child works (multi-level).
    const res2 = await setBotChatParentOnRequest(runtime, botA, ID_CHILD_B, ID_CHILD_A)
    expect(res2.parentChatId).toBe(ID_CHILD_A)

    // Self-parent refused.
    await expect(setBotChatParentOnRequest(runtime, botA, ID_PARENT, ID_PARENT)).rejects.toThrow(
      /own parent/i
    )

    // Cycle refused (ID_PARENT -> ID_CHILD_B -> ID_CHILD_A -> ID_PARENT).
    await expect(setBotChatParentOnRequest(runtime, botA, ID_PARENT, ID_CHILD_B)).rejects.toThrow(
      /cycle/i
    )

    // Cross-bot parent refused.
    await expect(
      setBotChatParentOnRequest(runtime, botA, ID_PARENT, ID_OTHER_BOT_CHAT)
    ).rejects.toThrow(/same bot/i)

    // Missing parent refused.
    await expect(
      setBotChatParentOnRequest(runtime, botA, ID_PARENT, '00000000-0000-4000-8000-000000000099')
    ).rejects.toThrow(/no parent chat/i)

    // Live Home Chat cannot be nested as a child.
    await expect(setBotChatParentOnRequest(runtime, botA, ID_HOME, ID_PARENT)).rejects.toThrow(
      /Home Chat/i
    )

    // Side chat CAN be nested under Home Chat.
    const underHome = await setBotChatParentOnRequest(runtime, botA, ID_PARENT, ID_HOME)
    expect(underHome.parentChatId).toBe(ID_HOME)

    // Clearing parent with null moves back to top level.
    const cleared = await setBotChatParentOnRequest(runtime, botA, ID_PARENT, null)
    expect(cleared.parentChatId).toBeNull()
    expect(database.botChatParents.listBotChatParentsForBot('bot-a').has(ID_PARENT)).toBe(false)
  })

  it('resolves --parent self and explicit ids for --chat new, rejecting cross-bot or missing caller', async () => {
    const botA = makeBot('bot-a', 'Planner Bot', 'fw-a', ID_HOME)
    mockRecordStore([
      makeRecord(ID_HOME, 'fw-a', 'Home Chat'),
      makeRecord(ID_PARENT, 'fw-a', 'Release Planning'),
      makeRecord(ID_OTHER_BOT_CHAT, 'fw-b', 'Other Bot Chat')
    ])
    const runtime = {
      ensureStructuredAgentSessionHost: async () => undefined,
      lookAround: NO_BACKGROUND_RUNS
    }

    await expect(resolveBotChatParentForNewChat(runtime, botA, 'self', ID_PARENT)).resolves.toBe(
      ID_PARENT
    )

    await expect(
      resolveBotChatParentForNewChat(runtime, botA, `chat:${ID_PARENT}`, null)
    ).resolves.toBe(ID_PARENT)

    await expect(resolveBotChatParentForNewChat(runtime, botA, 'self', null)).rejects.toThrow(
      /--parent self/i
    )

    await expect(
      resolveBotChatParentForNewChat(runtime, botA, 'self', ID_OTHER_BOT_CHAT)
    ).rejects.toThrow(/same bot/i)
  })

  it('includes parentChatId in listBotChats and overlayBotChats, degrading missing parents safely', () => {
    const database = openDb()
    const botA = makeBot('bot-a', 'Planner Bot', 'fw-a', ID_HOME)
    const records = [
      makeRecord(ID_HOME, 'fw-a', 'Home Chat'),
      makeRecord(ID_PARENT, 'fw-a', 'Release Planning'),
      makeRecord(ID_CHILD_A, 'fw-a', 'API Docs Update'),
      makeRecord(ID_CHILD_B, 'fw-a', 'Orphaned Child')
    ]
    const store = mockRecordStore(records)

    database.botChatParents.setBotChatParent('bot-a', ID_CHILD_A, ID_PARENT)
    // Simulate a deleted parent chat left in DB -> must degrade to top level on read.
    database.botChatParents.setBotChatParent(
      'bot-a',
      ID_CHILD_B,
      '00000000-0000-4000-8000-000000000099'
    )

    const rows = listBotChats(store, database, botA, null, NO_BACKGROUND_RUNS, 'sessions')
    const byId = new Map(rows.map((r) => [r.id, r]))
    expect(byId.get(ID_CHILD_A)?.parentChatId).toBe(ID_PARENT)
    expect(byId.get(ID_CHILD_B)?.parentChatId).toBeUndefined()
    expect(byId.get(ID_PARENT)?.parentChatId).toBeUndefined()

    const baseChats: BotChatBaseChat[] = [
      {
        chatId: ID_PARENT,
        home: false,
        title: 'Release Planning',
        origin: 'side',
        lastActiveAt: 2000,
        paneKey: `agent-session:${ID_PARENT}`,
        closed: false,
        empty: false
      },
      {
        chatId: ID_CHILD_A,
        home: false,
        title: 'API Docs Update',
        origin: 'side',
        lastActiveAt: 2100,
        paneKey: `agent-session:${ID_CHILD_A}`,
        closed: false,
        empty: false
      },
      {
        chatId: ID_CHILD_B,
        home: false,
        title: 'Orphaned Child',
        origin: 'side',
        lastActiveAt: 2200,
        paneKey: `agent-session:${ID_CHILD_B}`,
        closed: false,
        empty: false
      }
    ]
    const inputs: BotChatInputs = {
      bot: botA,
      workspaceId: folderWorkspaceKey('fw-a'),
      links: [],
      automationById: new Map(),
      runs: []
    }
    const overlaid = overlayBotChats(baseChats, inputs, {
      rowByPaneKey: new Map(),
      isUnread: undefined,
      tabTitles: new Map(),
      tabbed: new Set([ID_PARENT, ID_CHILD_A, ID_CHILD_B]),
      unseen: new Set(),
      parentByChatId: database.botChatParents.listBotChatParentsForBot('bot-a')
    })
    const overlaidById = new Map(overlaid.map((c) => [c.chatId, c]))
    expect(overlaidById.get(ID_CHILD_A)?.parentChatId).toBe(ID_PARENT)
    expect(overlaidById.get(ID_CHILD_B)?.parentChatId).toBeUndefined()
  })

  it('validates SendParams --parent requires --chat new and rejects --on / --onClient peer sends', () => {
    const ok = SendParams.safeParse({
      to: 'bot:Planner',
      chat: 'new',
      parent: 'self',
      type: 'handoff',
      subject: 'Sub-task'
    })
    expect(ok.success).toBe(true)

    const bad = SendParams.safeParse({
      to: 'bot:Planner',
      parent: 'self',
      type: 'handoff',
      subject: 'Sub-task'
    })
    expect(bad.success).toBe(false)

    const badPeer = SendParams.safeParse({
      on: 'remote-server',
      to: 'bot:Planner',
      chat: 'new',
      parent: ID_PARENT,
      type: 'handoff',
      subject: 'Sub-task'
    })
    expect(badPeer.success).toBe(false)

    const badClientPeer = SendParams.safeParse({
      onClient: 'laptop',
      to: 'bot:Planner',
      chat: 'new',
      parent: ID_PARENT,
      type: 'handoff',
      subject: 'Sub-task'
    })
    expect(badClientPeer.success).toBe(false)
  })
})
