import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createStructuredChatNamingHandler } from '../../../native-chat/structured-chat-naming'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../shared/bot-types'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore
} from '../records/agent-session-record-store-test-harness'
import { seedTestAgentSessionRecordStore } from '../records/agent-session-record-store-persistence.test-fixture'
import { structuredChatNamingDeps } from './structured-chat-naming-runtime'
import type { StructuredChatNamingDeps } from '../../../native-chat/conversation-naming/structured-chat-naming-types'
import { getDefaultSourceControlAiSettings } from '../../../../shared/source-control/ai/settings/source-control-ai-settings'

vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: vi.fn()
}))

function namingDeps(
  settings: ReturnType<StructuredChatNamingDeps['getSettings']> = {},
  options: { bots?: readonly Bot[]; isWorkerChat?: (record: AgentSessionRecord) => boolean } = {}
) {
  return structuredChatNamingDeps(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these settings fall back to defaults
    () => ({ getSettings: () => settings, getBots: () => options.bots ?? [] }) as never,
    {
      resolveWorkspace: async () => ({ path: '/repo', executionHostId: LOCAL_EXECUTION_HOST_ID }),
      resolveNamingEnvironment: async () => ({}),
      getAgentEnvResolvers: () => undefined,
      workerTaskTitle: () => null,
      isWorkerChat: options.isWorkerChat,
      retitleOpenTab: () => {}
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming only warns
    { warn: vi.fn() } as never
  )
}

describe('Antigravity chat naming consent', () => {
  it('runs agy only while the person has opted in', async () => {
    const generateText = vi.fn(async (_input: { shouldExecute?: () => boolean }) => 'Fix login')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming reads only the adapter's generateText
    vi.mocked(getStructuredAgentSessionHost).mockReturnValue({
      deps: { adapter: { generateText } }
    } as never)
    const settings: { antigravityChatNaming?: boolean } = {}
    const deps = namingDeps(settings)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming reads only these record fields
    const record = {
      sessionId: 'chat-1',
      provider: 'antigravity',
      accountHome: { variable: 'GEMINI_HOME', path: '/home/me/.gemini' },
      location: { workspaceId: 'ws-1', wslDistro: null }
    } as never

    expect(await deps.generate(record, 'the login button does nothing')).toBeNull()
    expect(generateText).not.toHaveBeenCalled()

    settings.antigravityChatNaming = true
    expect(await deps.generate(record, 'the login button does nothing')).toEqual({
      name: 'Fix login'
    })
    const { shouldExecute } = generateText.mock.calls[0]![0]
    expect(shouldExecute?.()).toBe(true)
    // Turning it off stops a run that hasn't sent its prompt yet.
    settings.antigravityChatNaming = false
    expect(shouldExecute?.()).toBe(false)
  })
})

describe("a provider's title for a bot's chats", () => {
  // Orca session ids, so a /clear chain resolves to its root.
  const SIDE_CHAT = '00000000-0000-4000-8000-0000000000a1'
  const OWNER_HOME = '00000000-0000-4000-8000-0000000000b1'
  const OWNER_HOME_CLEARED = '00000000-0000-4000-8000-0000000000b2'
  const TEAMMATE_HOME = '00000000-0000-4000-8000-0000000000c1'
  const USER_NAMED = '00000000-0000-4000-8000-0000000000d1'
  const WORKER = '00000000-0000-4000-8000-0000000000e1'
  const bot = makeTestBot({
    folderWorkspaceId: 'bot-home',
    chatSessionId: OWNER_HOME,
    shares: [
      {
        kind: 'account',
        shareId: 'share-alice',
        accountId: 'acct-alice',
        name: 'Alice',
        email: 'alice@example.com',
        addedAt: 1,
        acceptedAt: 2,
        homeSessionId: TEAMMATE_HOME
      }
    ]
  })
  const BOT_HOME = folderWorkspaceKey(bot.folderWorkspaceId)
  let stateDirectory: string

  beforeEach(async () => {
    stateDirectory = await mkdtemp(join(tmpdir(), 'bot-provider-title-'))
  })

  afterEach(async () => {
    await closeTestAgentSessionRecordStores()
    await rm(stateDirectory, { recursive: true, force: true })
  })

  function botChat(
    sessionId: string,
    fields: Partial<AgentSessionRecord> = {}
  ): AgentSessionRecord {
    const record = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
    return {
      ...record,
      conversationName: 'seeded from the first prompt',
      ...fields,
      location: { ...record.location, workspaceId: BOT_HOME }
    }
  }

  async function botHomeChats(settings: ReturnType<StructuredChatNamingDeps['getSettings']> = {}) {
    await seedTestAgentSessionRecordStore(stateDirectory, {
      records: [
        botChat(SIDE_CHAT),
        botChat(OWNER_HOME, {
          conversationCommand: {
            command: 'clear',
            state: 'completed',
            replacementSessionId: OWNER_HOME_CLEARED,
            operationId: 'clear-home',
            callerKey: 'caller',
            phase: 'committed'
          }
        }),
        botChat(OWNER_HOME_CLEARED),
        botChat(TEAMMATE_HOME),
        botChat(USER_NAMED, { conversationName: 'My plan', conversationNameSource: 'user' }),
        botChat(WORKER)
      ]
    })
    const store = await openTestAgentSessionRecordStore(stateDirectory)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: provider naming reads only the host's store; isBotHome stays true so a workspace-wide bot gate fails
    vi.mocked(getStructuredAgentSessionHost).mockReturnValue({
      deps: { store, isBotHome: (workspaceId: string) => workspaceId === BOT_HOME }
    } as never)
    const deps = namingDeps(settings, {
      bots: [bot],
      isWorkerChat: (record) => record.sessionId === WORKER
    })
    return { store, deps, naming: createStructuredChatNamingHandler(deps) }
  }

  it('names a side chat in the bot home from the provider title', async () => {
    const { store, naming } = await botHomeChats()
    expect(await naming.setProviderName(SIDE_CHAT, 'Release checklist')).toBe(true)
    expect(store.getRecord(SIDE_CHAT)?.conversationName).toBe('Release checklist')
  })

  it('keeps a custom name when provider titles arrive before and after generation', async () => {
    const sourceControlAi = getDefaultSourceControlAiSettings()
    sourceControlAi.actions = {
      ...sourceControlAi.actions,
      conversationName: { commandInputTemplate: '{basePrompt}\n请使用简短中文标题。' }
    }
    const { store, deps } = await botHomeChats({ sourceControlAi })
    await store.setConversationName(SIDE_CHAT, null)
    const firstPrompt = 'Plan the release'
    const naming = createStructuredChatNamingHandler({
      ...deps,
      readFirstPrompt: async () => firstPrompt,
      generate: async () => ({ name: '发布计划' })
    })

    await naming.setProviderName(SIDE_CHAT, 'Release checklist')
    naming(
      {
        sessionId: SIDE_CHAT,
        workspaceId: BOT_HOME,
        agent: 'claude',
        status: 'working',
        latestPrompt: firstPrompt,
        updatedAt: 1
      },
      { replay: false, firstInputSubmissionKey: 'first-submission' }
    )
    await vi.waitFor(() => expect(naming.activeSessionIds()).toEqual([]))
    await naming.setProviderName(SIDE_CHAT, 'Release plan')
    expect(store.getRecord(SIDE_CHAT)?.conversationName).toBe('发布计划')
  })

  it.each([
    ["the owner's Home", OWNER_HOME],
    ["the Home's /clear successor", OWNER_HOME_CLEARED],
    ["a teammate's Home", TEAMMATE_HOME],
    ['a user-named chat', USER_NAMED],
    ['a worker chat', WORKER]
  ])('keeps the name of %s', async (_chat, sessionId) => {
    const { store, naming } = await botHomeChats()
    const before = store.getRecord(sessionId)?.conversationName
    expect(await naming.setProviderName(sessionId, 'Release checklist')).toBe(false)
    expect(store.getRecord(sessionId)?.conversationName).toBe(before)
  })
})
