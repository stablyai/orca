import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { BotHomeOf } from '../../shared/bots/bot-home-of'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BotController } from './bot-controller'
import { closeReplacedBotChat, handOverReplacedBotChatRuns } from './bot-chat-replacement'
import { botChatSessions, type BotChatHost } from './bot-chat-session'

const HOME = '7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1200'
const SIDE = '7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1201'
const OTHER_CHAT = '7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1203'
const HOME_FOLDER_ID = 'fw-bot-1200'
const makeBot = (chatSessionId: string = HOME, agent: 'codex' | 'claude' = 'codex'): Bot => ({
  id: 'bot-1200',
  name: 'Builder Bot',
  hostId: 'local',
  folder: 'builder-bot',
  folderWorkspaceId: HOME_FOLDER_ID,
  agent,
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId,
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 1
})
const asStub = <T>(stub: unknown) => stub as T
const asRuntime = (stub: unknown) => asStub<OrcaRuntimeService>(stub)
const asRuntimeStore = (stub: unknown) => asStub<RuntimeStore>(stub)
const botRecord = (sessionId: string, conversationName?: string) =>
  agentSessionConversationView(
    agentSessionRecordFixture({
      sessionId,
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) },
      ...(conversationName ? { conversationName } : {})
    })
  )
function makeFakeHost(
  records: Map<string, ReturnType<typeof agentSessionConversationView>>
): StructuredAgentSessionHost {
  const visible = (id: string) => records.has(id)
  const get = (id: string) => records.get(id) ?? null
  const list = () => [...records.values()]
  const noop = vi.fn(async () => {})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test host for close/replace invariants.
  return {
    deps: {
      store: {
        getRecord: get,
        getConversation: get,
        listRecords: list,
        listConversations: list,
        isSessionTabVisible: visible,
        readOnly: false
      },
      logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() }
    },
    reads: { agentStarting: () => false, startWindingDown: () => false, startAttemptsEnded: noop },
    hasSession: () => false,
    isSessionTabVisible: visible,
    getSessionTabId: (id: string) => (visible(id) ? `tab-${id}` : null),
    setSessionTabVisibility: noop,
    setUserConversationName: noop,
    close: noop
  } as unknown as StructuredAgentSessionHost
}

describe('promoting a chat to the Home Chat', () => {
  let db: OrchestrationDb | undefined
  let tmpDir: string | undefined
  afterEach(() => {
    setStructuredAgentSessionHost(null)
    db?.close()
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('refuses another person, a mismatched agent and a foreign Home before closing; returns the live Home', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-promote-refusals-'))
    db = new OrchestrationDb(join(tmpDir, 'orchestration.db'))
    const bot = makeBot(HOME, 'codex')
    const records = new Map<string, ReturnType<typeof agentSessionConversationView>>([
      [HOME, botRecord(HOME, 'Home')],
      [SIDE, botRecord(SIDE, 'Review lane')]
    ])
    const host = makeFakeHost(records)
    setStructuredAgentSessionHost(host)
    let currentBot = bot
    let closeCalls = 0
    const runtimeStore = asRuntimeStore({
      getBots: () => [currentBot],
      saveBot: (next: Bot) => {
        currentBot = next
      },
      removeBot: vi.fn(),
      getProjectGroups: () => [],
      createProjectGroup: vi.fn(),
      getFolderWorkspaces: () => [],
      updateFolderWorkspace: vi.fn(),
      flushPendingOrThrowAsync: async () => {}
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow deps stub for BotController.setHome.
    const bots = new BotController({
      getStore: () => runtimeStore,
      notifyBotsWritten: vi.fn(),
      botsRoot: () => tmpDir!,
      filesystem: {
        readText: async () => null,
        statFile: async () => false,
        writeText: async () => {}
      }
    } as unknown as ConstructorParameters<typeof BotController>[0])
    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      bots,
      chatTabPeople: () => [],
      chatTabPersonOf: () => 'no-one' as const,
      closeChatTabs: async () => ({ hostList: true }),
      getOrchestrationDb: () => db!,
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      currentLocalStructuredSessionPresentation: () => null,
      captureStructuredAgentSessionPresentation: () => ({ raw: null }),
      retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
      removeCapturedStructuredSessionSavedTabs: vi.fn(),
      notifyMessageArrived: vi.fn()
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host satisfies BotChatHost methods used here.
    const chatHost = host as unknown as BotChatHost
    const base = {
      bots,
      host: async () => chatHost,
      createChat: async (_b: Bot, nextId: string) => {
        records.set(nextId, botRecord(nextId))
      },
      showTab: async () => {},
      closeChat: async (id: string) => {
        closeCalls++
        return closeReplacedBotChat(runtime, id)
      },
      handOverRuns: (b: Bot, of: BotHomeOf, prev: string | null, next: string) =>
        handOverReplacedBotChatRuns(runtime, b, prev, next, of),
      dropUnreadMail: async () => {},
      homeOfChat: () => 'owner' as const,
      isThreadLinked: () => false
    }
    const sessions = botChatSessions(base)
    // Already this Home: the live session comes back and nothing closes.
    expect(await sessions.promote(bot.id, HOME, null, () => ({ sessionId: HOME }))).toBe(HOME)
    expect(closeCalls).toBe(0)
    // Another person's chat, even after their share is gone (bot and chat agents match here).
    currentBot = makeBot(HOME, 'claude')
    await expect(
      botChatSessions({ ...base, workPersonOf: () => ({ accountId: 'acct-gone' }) }).promote(
        bot.id,
        SIDE,
        null,
        () => ({ sessionId: SIDE })
      )
    ).rejects.toThrow('another person’s chat')
    expect([currentBot.chatSessionId, closeCalls]).toEqual([HOME, 0])
    // A mismatched agent is not a side effect of moving the Home (SIDE is a claude chat, bot codex).
    currentBot = makeBot(HOME, 'codex')
    await expect(sessions.promote(bot.id, SIDE, null, () => ({ sessionId: SIDE }))).rejects.toThrow(
      'only a codex chat'
    )
    expect([currentBot.chatSessionId, closeCalls]).toEqual([HOME, 0])
  })

  it('starts a fresh Home when the target is /clear-ed while the old Home closes', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-promote-cleared-'))
    db = new OrchestrationDb(join(tmpDir, 'orchestration.db'))
    const bot = makeBot(HOME, 'claude')
    const records = new Map<string, ReturnType<typeof agentSessionConversationView>>([
      [HOME, botRecord(HOME, 'Home')],
      [SIDE, botRecord(SIDE, 'Review lane')]
    ])
    const host = makeFakeHost(records)
    setStructuredAgentSessionHost(host)
    let currentBot = bot
    const runtimeStore = asRuntimeStore({
      getBots: () => [currentBot],
      saveBot: (next: Bot) => {
        currentBot = next
      },
      removeBot: vi.fn(),
      getProjectGroups: () => [],
      createProjectGroup: vi.fn(),
      getFolderWorkspaces: () => [],
      updateFolderWorkspace: vi.fn(),
      flushPendingOrThrowAsync: async () => {}
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow deps stub for BotController.setHome.
    const bots = new BotController({
      getStore: () => runtimeStore,
      notifyBotsWritten: vi.fn(),
      botsRoot: () => tmpDir!,
      filesystem: {
        readText: async () => null,
        statFile: async () => false,
        writeText: async () => {}
      }
    } as unknown as ConstructorParameters<typeof BotController>[0])
    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      bots,
      chatTabPeople: () => [],
      chatTabPersonOf: () => 'no-one' as const,
      closeChatTabs: async () => ({ hostList: true }),
      getOrchestrationDb: () => db!,
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      currentLocalStructuredSessionPresentation: () => null,
      captureStructuredAgentSessionPresentation: () => ({ raw: null }),
      retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
      removeCapturedStructuredSessionSavedTabs: vi.fn(),
      notifyMessageArrived: vi.fn()
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host satisfies BotChatHost methods used here.
    const chatHost = host as unknown as BotChatHost
    const sessions = botChatSessions({
      bots,
      host: async () => chatHost,
      createChat: async (_b: Bot, nextId: string) => {
        records.set(nextId, botRecord(nextId))
      },
      showTab: async () => {},
      closeChat: (id: string) => closeReplacedBotChat(runtime, id),
      handOverRuns: (b: Bot, of: BotHomeOf, prev: string | null, next: string) =>
        handOverReplacedBotChatRuns(runtime, b, prev, next, of),
      dropUnreadMail: async () => {},
      homeOfChat: () => 'owner' as const,
      isThreadLinked: () => false
    })
    let resolves = 0
    await expect(
      sessions.promote(bot.id, SIDE, null, () =>
        ++resolves === 1 ? { sessionId: SIDE } : { sessionId: OTHER_CHAT }
      )
    ).rejects.toThrow('a new Home Chat was started')
    expect(currentBot.chatSessionId).not.toBe(SIDE)
    expect(currentBot.chatSessionId).not.toBe(HOME)
  })
})
