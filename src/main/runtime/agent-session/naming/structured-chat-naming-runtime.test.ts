import { appendFile, mkdtemp, rm } from 'node:fs/promises'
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
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { adoptCodexThreadNames } from './codex-thread-name-adoption'
import { structuredChatNamingDeps } from './structured-chat-naming-runtime'
import type { StructuredChatNamingDeps } from '../../../native-chat/conversation-naming/structured-chat-naming-types'
import { getDefaultSourceControlAiSettings } from '../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { firstStructuredAgentSessionPrompt } from '../../../../shared/agent-session/requests/structured-agent-session-first-prompt'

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
  const REPLACED_HOME = '00000000-0000-4000-8000-0000000000f1'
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

  async function botHomeChats() {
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
        botChat(WORKER),
        botChat(REPLACED_HOME, {
          provider: 'codex',
          accountHome: { variable: 'CODEX_HOME', path: stateDirectory },
          providerHandleChain: [
            {
              linkId: 'link-1',
              origin: 'created',
              mintedAtFence: 7,
              observedAt: 1_000,
              handle: codexProviderHandle('thread-home')
            }
          ]
        })
      ]
    })
    const store = await openTestAgentSessionRecordStore(stateDirectory)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: provider naming reads only the host's store; isBotHome stays true so a workspace-wide bot gate fails
    vi.mocked(getStructuredAgentSessionHost).mockReturnValue({
      deps: { store, isBotHome: (workspaceId: string) => workspaceId === BOT_HOME }
    } as never)
    const deps = namingDeps(
      {},
      { bots: [bot], isWorkerChat: (record) => record.sessionId === WORKER }
    )
    return { store, naming: createStructuredChatNamingHandler(deps) }
  }

  it('names a side chat in the bot home from the provider title', async () => {
    const { store, naming } = await botHomeChats()
    expect(await naming.setProviderName(SIDE_CHAT, 'Release checklist')).toBe(true)
    expect(store.getRecord(SIDE_CHAT)?.conversationName).toBe('Release checklist')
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

  it('never gives a replaced Home back the Home name Orca saved in Codex', async () => {
    const { store, naming } = await botHomeChats()
    const nameAfterCodexSays = async (name: string) => {
      await appendFile(
        join(stateDirectory, 'session_index.jsonl'),
        `${JSON.stringify({ id: 'thread-home', thread_name: name })}\n`
      )
      await adoptCodexThreadNames({ store, conversationNaming: naming }, [REPLACED_HOME])
      return store.getRecord(REPLACED_HOME)?.conversationName
    }
    expect(await nameAfterCodexSays('Home')).toBe('seeded from the first prompt')
    expect(await nameAfterCodexSays('Alice’s Home')).toBe('seeded from the first prompt')
    expect(await nameAfterCodexSays('Release checklist')).toBe('Release checklist')
  })
})

describe('provider titles vs automatic chat naming', () => {
  const SESSION = '00000000-0000-4000-8000-0000000000f1'
  let stateDirectory: string

  beforeEach(async () => {
    stateDirectory = await mkdtemp(join(tmpdir(), 'chat-naming-precedence-'))
  })

  afterEach(async () => {
    await closeTestAgentSessionRecordStores()
    await rm(stateDirectory, { recursive: true, force: true })
  })

  function customTemplateSettings(agentId: 'cursor' | null) {
    const sourceControlAi = getDefaultSourceControlAiSettings()
    sourceControlAi.actions = {
      ...sourceControlAi.actions,
      conversationName: {
        agentId,
        commandInputTemplate: '{basePrompt}\n请使用简短中文标题。'
      }
    }
    return sourceControlAi
  }

  function cursorHandleChain(nativeId: string): AgentSessionRecord['providerHandleChain'] {
    return [
      {
        linkId: 'link-1',
        origin: 'created',
        mintedAtFence: 7,
        observedAt: 1_000,
        handle: { transport: 'acp', agent: 'cursor', nativeId }
      }
    ]
  }

  async function seedChat(
    recordFields: Partial<Omit<AgentSessionRecord, 'location'>> & {
      location?: Partial<AgentSessionRecord['location']>
    },
    settings: ReturnType<StructuredChatNamingDeps['getSettings']>,
    generateText?: (input: { prompt: string }) => Promise<string | null>,
    namingPrompt: (sessionId: string, hostStartedAt?: number) => Promise<string> = async () =>
      'Plan the release'
  ) {
    const base = agentSessionRecordFixture(
      agentSessionLeaseFixture({ sessionId: SESSION, provenHandleLinkId: null })
    )
    const { location, ...rest } = recordFields
    await seedTestAgentSessionRecordStore(stateDirectory, {
      records: [
        { ...base, providerHandleChain: [], ...rest, location: { ...base.location, ...location } }
      ]
    })
    const store = await openTestAgentSessionRecordStore(stateDirectory)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming reads store, namingPrompt, and adapter.generateText
    vi.mocked(getStructuredAgentSessionHost).mockReturnValue({
      deps: { store, adapter: { generateText } },
      namingPrompt
    } as never)
    const deps = namingDeps(settings)
    return { store, deps, naming: createStructuredChatNamingHandler(deps) }
  }

  it.each(['cursor', 'antigravity'] as const)(
    'keeps a custom-agent title on %s chats when provider titles arrive before and after generation',
    async (provider) => {
      const { store, deps } = await seedChat(
        { provider },
        { sourceControlAi: customTemplateSettings('cursor') }
      )
      const naming = createStructuredChatNamingHandler({
        ...deps,
        generate: async () => ({ name: '发布计划' })
      })

      expect(await naming.setProviderName(SESSION, 'Release checklist')).toBe(false)
      naming(
        {
          sessionId: SESSION,
          workspaceId: 'workspace-1',
          agent: provider,
          status: 'working',
          latestPrompt: 'Plan the release',
          updatedAt: 1
        },
        { replay: false, firstInputSubmissionKey: 'first-submission' }
      )
      await vi.waitFor(() => expect(naming.activeSessionIds()).toEqual([]))
      expect(await naming.setProviderName(SESSION, 'Release plan')).toBe(false)
      expect(store.getRecord(SESSION)?.conversationName).toBe('发布计划')

      expect(await naming.setUserName(SESSION, 'Manual title', 'rename')).toMatchObject({
        name: 'Manual title',
        applied: true
      })
      expect(store.getRecord(SESSION)?.conversationName).toBe('Manual title')
    }
  )

  it('accepts a provider title on an existing chat without a naming job', async () => {
    const { store, naming } = await seedChat(
      { provider: 'codex', conversationName: 'Plan the release' },
      { nativeChatAutoNameWithAgent: true }
    )
    expect(await naming.setProviderName(SESSION, 'Release checklist')).toBe(true)
    expect(store.getRecord(SESSION)?.conversationName).toBe('Release checklist')
  })

  it.each(['applied', 'discarded', 'rapid off/on'] as const)(
    'protects pending titles and respects the %s result',
    async (outcome) => {
      const settings = { nativeChatAutoNameWithAgent: true }
      const { store, deps } = await seedChat({ provider: 'codex' }, settings)
      const result = Promise.withResolvers<{ name: string }>()
      const started = Promise.withResolvers<void>()
      const settled = Promise.withResolvers<void>()
      let generating = false
      const naming = createStructuredChatNamingHandler({
        ...deps,
        onNamed: () => {
          if (generating && naming.activeSessionIds().length === 0) {
            settled.resolve()
          }
        },
        generate: async () => {
          if (generating) {
            return null
          }
          generating = true
          started.resolve()
          return result.promise
        }
      })
      naming(
        {
          sessionId: SESSION,
          workspaceId: 'workspace-1',
          agent: 'codex',
          status: 'working',
          latestPrompt: 'Plan the release',
          updatedAt: 1
        },
        { replay: false, firstInputSubmissionKey: 'first-submission' }
      )
      expect(await naming.setProviderName(SESSION, 'Early title')).toBe(false)
      await started.promise
      expect(await naming.setProviderName(SESSION, 'Mid-flight title')).toBe(false)
      if (outcome !== 'applied') {
        settings.nativeChatAutoNameWithAgent = false
      }
      if (outcome === 'rapid off/on') {
        expect(naming.activeSessionIds()).toEqual([])
        settings.nativeChatAutoNameWithAgent = true
      }
      result.resolve({ name: 'Release plan' })
      await settled.promise
      settings.nativeChatAutoNameWithAgent = true
      if (outcome === 'applied') {
        naming.regenerate(SESSION)
        await vi.waitFor(() => expect(naming.activeSessionIds()).toEqual([]))
      }
      expect(await naming.setProviderName(SESSION, 'Late title')).toBe(outcome !== 'applied')
      expect(store.getRecord(SESSION)?.conversationName).toBe(
        outcome === 'applied' ? 'Release plan' : 'Late title'
      )
    }
  )

  it('keeps opt-in Antigravity naming over provider titles through the real generate path', async () => {
    const midGeneration = Promise.withResolvers<string>()
    const started = Promise.withResolvers<void>()
    const generateText = vi.fn(async () => {
      started.resolve()
      return midGeneration.promise
    })
    const { store, naming } = await seedChat(
      { provider: 'antigravity' },
      { antigravityChatNaming: true },
      generateText
    )

    expect(await naming.setProviderName(SESSION, 'Release checklist')).toBe(false)
    naming(
      {
        sessionId: SESSION,
        workspaceId: 'workspace-1',
        agent: 'antigravity',
        status: 'working',
        latestPrompt: 'Plan the release',
        updatedAt: 1
      },
      { replay: false, firstInputSubmissionKey: 'first-submission' }
    )
    await started.promise
    expect(await naming.setProviderName(SESSION, 'Mid-flight title')).toBe(false)
    midGeneration.resolve('发布计划')
    await vi.waitFor(() => expect(naming.activeSessionIds()).toEqual([]))
    expect(await naming.setProviderName(SESSION, 'Release plan')).toBe(false)
    expect(store.getRecord(SESSION)?.conversationName).toBe('发布计划')
  })

  it.each([
    {
      label: 'a template-only recipe on Cursor',
      record: { provider: 'cursor' as const },
      settings: { sourceControlAi: customTemplateSettings(null) }
    },
    {
      label: 'a template-only recipe on unopted Antigravity',
      record: { provider: 'antigravity' as const },
      settings: { sourceControlAi: customTemplateSettings(null) }
    },
    {
      label: 'a custom naming agent on a WSL chat',
      record: { provider: 'cursor' as const, location: { wslDistro: 'Ubuntu' } },
      settings: { sourceControlAi: customTemplateSettings('cursor') }
    }
  ])(
    'adopts provider titles when the real runtime skips generation for $label',
    async ({ record, settings }) => {
      const { store, deps, naming } = await seedChat(record, settings)
      expect(await deps.generate(store.getRecord(SESSION)!, 'Plan the release')).toBeNull()

      naming(
        {
          sessionId: SESSION,
          workspaceId: 'workspace-1',
          agent: record.provider,
          status: 'working',
          latestPrompt: 'Plan the release',
          updatedAt: 1
        },
        { replay: false, firstInputSubmissionKey: 'first-submission' }
      )
      await vi.waitFor(() =>
        expect(store.getRecord(SESSION)?.conversationName).toBe('Plan the release')
      )
      await vi.waitFor(() => expect(naming.activeSessionIds()).toEqual([]))

      expect(await naming.setProviderName(SESSION, 'Release checklist')).toBe(true)
      expect(store.getRecord(SESSION)?.conversationName).toBe('Release checklist')
    }
  )

  it('adopts provider titles when a symbol-only first prompt skips custom naming, then re-protects after regenerate', async () => {
    const prompts = ['?']
    const generate = vi.fn(async () => ({ name: '修复登录' }))
    const { store, deps } = await seedChat(
      {
        provider: 'cursor',
        providerHandleChain: cursorHandleChain('cursor-session-1'),
        providerConversationTitle: { providerSessionId: 'old-session', title: 'Stale rewind title' }
      },
      { sourceControlAi: customTemplateSettings('cursor') },
      undefined,
      async (_id, hostStartedAt) =>
        firstStructuredAgentSessionPrompt(
          (hostStartedAt !== undefined ? prompts.slice(0, 1) : prompts).map((text, index) => ({
            itemId: `u${index + 1}`,
            revision: 1,
            sequence: index + 1,
            observedAt: index + 1,
            body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
          }))
        )
    )
    const naming = createStructuredChatNamingHandler({ ...deps, generate })

    naming(
      {
        sessionId: SESSION,
        workspaceId: 'workspace-1',
        agent: 'cursor',
        status: 'working',
        latestPrompt: '?',
        updatedAt: 1
      },
      { replay: false, firstInputSubmissionKey: 'first-submission' }
    )
    await vi.waitFor(() => expect(naming.activeSessionIds()).toEqual([]))
    expect(generate).not.toHaveBeenCalled()
    expect(store.getRecord(SESSION)?.conversationName).toBeUndefined()

    expect(await naming.setProviderName(SESSION, 'Quick question')).toBe(true)
    expect(store.getRecord(SESSION)?.conversationName).toBe('Quick question')

    expect(await naming.setProviderName(SESSION, 'Fix login redirect')).toBe(true)
    expect(store.getRecord(SESSION)?.conversationName).toBe('Fix login redirect')

    prompts.push('Fix the login redirect')
    expect(naming.regenerate(SESSION)).toBe(true)
    await vi.waitFor(() => expect(naming.activeSessionIds()).toEqual([]))
    expect(store.getRecord(SESSION)?.conversationName).toBe('修复登录')

    expect(await naming.setProviderName(SESSION, 'Late provider title')).toBe(false)
    expect(store.getRecord(SESSION)?.conversationName).toBe('修复登录')
  })

  it.each(['before observe', 'during prompt read', 'persisted on matching handle'] as const)(
    'applies a provider title (%s) when a symbol-only first prompt skips custom naming',
    async (timing) => {
      const promptRead = Promise.withResolvers<string>()
      const startedRead = Promise.withResolvers<void>()
      const generate = vi.fn(async () => ({ name: '发布计划' }))
      const { store, deps } = await seedChat(
        timing === 'persisted on matching handle'
          ? {
              provider: 'cursor',
              providerHandleChain: cursorHandleChain('cursor-session-1'),
              providerConversationTitle: {
                providerSessionId: 'cursor-session-1',
                title: 'Persisted emoji title'
              }
            }
          : { provider: 'cursor' },
        { sourceControlAi: customTemplateSettings('cursor') },
        undefined,
        async () => {
          startedRead.resolve()
          return promptRead.promise
        }
      )
      const naming = createStructuredChatNamingHandler({ ...deps, generate })

      if (timing === 'before observe') {
        expect(await naming.setProviderName(SESSION, 'Early emoji title')).toBe(false)
      }
      naming(
        {
          sessionId: SESSION,
          workspaceId: 'workspace-1',
          agent: 'cursor',
          status: 'working',
          latestPrompt: '🚀',
          updatedAt: 1
        },
        { replay: false, firstInputSubmissionKey: 'first-submission' }
      )
      await startedRead.promise
      if (timing === 'during prompt read') {
        expect(await naming.setProviderName(SESSION, 'Mid-read emoji title')).toBe(false)
      }
      promptRead.resolve(
        firstStructuredAgentSessionPrompt([
          {
            itemId: 'u1',
            revision: 1,
            sequence: 1,
            observedAt: 1,
            body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '🚀' }] }
          }
        ])
      )
      await vi.waitFor(() => expect(naming.activeSessionIds()).toEqual([]))

      expect(generate).not.toHaveBeenCalled()
      expect(store.getRecord(SESSION)?.conversationName).toBe(
        timing === 'before observe'
          ? 'Early emoji title'
          : timing === 'during prompt read'
            ? 'Mid-read emoji title'
            : 'Persisted emoji title'
      )
    }
  )

  it('allows provider titles when a naming job settles unnamed after auto-naming off/on or failed regenerate', async () => {
    const settings: ReturnType<StructuredChatNamingDeps['getSettings']> = {
      nativeChatAutoName: false,
      sourceControlAi: customTemplateSettings('cursor')
    }
    const generate = vi.fn(async () => ({ error: 'agent unavailable' }))
    const { store, deps } = await seedChat({ provider: 'cursor' }, settings)
    const naming = createStructuredChatNamingHandler({ ...deps, generate, wait: async () => {} })

    naming(
      {
        sessionId: SESSION,
        workspaceId: 'workspace-1',
        agent: 'cursor',
        status: 'working',
        latestPrompt: 'Plan the release',
        updatedAt: 1
      },
      { replay: false, firstInputSubmissionKey: 'first-submission' }
    )
    await vi.waitFor(() => expect(naming.activeSessionIds()).toEqual([]))
    expect(await naming.setProviderName(SESSION, 'Blocked while off')).toBe(false)
    expect(store.getRecord(SESSION)?.conversationName).toBeUndefined()

    settings.nativeChatAutoName = true
    expect(await naming.setProviderName(SESSION, 'After re-enable')).toBe(true)
    expect(store.getRecord(SESSION)?.conversationName).toBe('After re-enable')

    expect(await naming.setUserName(SESSION, 'Temp', 'rename')).toMatchObject({ applied: true })
    expect(await naming.setUserName(SESSION, 'Temp', 'release')).toMatchObject({ applied: true })
    await vi.waitFor(() => expect(naming.activeSessionIds()).toEqual([]))
    expect(generate).toHaveBeenCalledTimes(1)
    expect(store.getRecord(SESSION)?.conversationName).toBeUndefined()

    expect(await naming.setProviderName(SESSION, 'Provider fallback title')).toBe(true)
    expect(store.getRecord(SESSION)?.conversationName).toBe('Provider fallback title')
  })

  it('keeps custom naming protected after an explicit run before the first prompt', async () => {
    let prompt = ''
    const generate = vi.fn(async () => ({ name: '发布计划' }))
    const { store, deps } = await seedChat(
      { provider: 'cursor' },
      { sourceControlAi: customTemplateSettings('cursor') },
      undefined,
      async () => prompt
    )
    const naming = createStructuredChatNamingHandler({ ...deps, generate })

    expect(await naming.setProviderName(SESSION, 'New Agent')).toBe(false)
    expect(naming.regenerate(SESSION)).toBe(true)
    await vi.waitFor(() => expect(naming.activeSessionIds()).toEqual([]))
    expect(store.getRecord(SESSION)?.conversationName).toBeUndefined()
    expect(await naming.setProviderName(SESSION, 'Still blocked')).toBe(false)

    prompt = 'Plan the release'
    naming(
      {
        sessionId: SESSION,
        workspaceId: 'workspace-1',
        agent: 'cursor',
        status: 'working',
        latestPrompt: prompt,
        updatedAt: 1
      },
      { replay: false, firstInputSubmissionKey: 'first-submission' }
    )
    await vi.waitFor(() => expect(naming.activeSessionIds()).toEqual([]))
    expect(generate).toHaveBeenCalledTimes(1)
    expect(store.getRecord(SESSION)?.conversationName).toBe('发布计划')
  })
})
