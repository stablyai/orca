import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { BotProviderError } from '../../shared/bots/bot-provider-errors'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import { agentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { claudeProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { CLAUDE_STRUCTURED_AGENT } from '../claude/structured/claude-structured-agent-definition'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationSessionCaller } from '../runtime/orchestration/addressing/orchestration-caller-identity'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { resolveWorkerStartWithBotProviderGate } from '../runtime/rpc/methods/orchestration/worker/start/admission/worker-start-bot-provider-gate'
import { botChatSessions, type BotChatHost } from './bot-chat-session'
import { BotProviderCredentialStore } from './bot-provider-credentials'
import {
  assertReusableBotChatForProvider,
  createBotProviderSessionResolver,
  createOrchestrationWorkerLineageLookup,
  isReusableBotChatForProvider
} from './bot-provider-session-binding'
import { BotProviderStore } from './bot-provider-store'

function createMockSecretStore(): SecretStore {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plainText: string) =>
      Buffer.from(`ENC:${Buffer.from(plainText, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (cipher: Buffer) =>
      Buffer.from(cipher.toString('utf8').slice('ENC:'.length), 'base64').toString('utf8'),
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' })
  }
}

function asOrcaSessionId(value: string): OrcaSessionId {
  if (!isOrcaSessionId(value)) {
    throw new Error(`Expected OrcaSessionId: ${value}`)
  }
  return value
}

function makeSessionCaller(
  orcaSessionId: OrcaSessionId,
  workspaceId: string
): OrchestrationSessionCaller {
  const address = formatOrcaSessionAddress(orcaSessionId)
  return {
    address,
    terminalHandle: address,
    paneKey: null,
    orcaSessionId,
    sessionId: orcaSessionId,
    workspaceId
  }
}

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: overrides.id ?? 'bot-iso',
    name: overrides.name ?? 'Isolation Bot',
    hostId: 'local',
    folder: overrides.folder ?? 'isolation-bot',
    folderWorkspaceId: overrides.folderWorkspaceId ?? 'fw-iso',
    agent: overrides.agent ?? 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    ...overrides
  }
}

function insertDispatchRow(
  db: OrchestrationDb,
  row: {
    id: string
    taskId: string
    assigneeSessionId?: string | null
    creatorSessionId?: string | null
    creatorDispatchId?: string | null
  }
): void {
  db.db
    .prepare(
      `INSERT INTO dispatch_contexts (
        id, run_id, task_id, contract_version, status, failure_count, depth,
        assignee_orca_session_id, creator_orca_session_id, creator_dispatch_id, dispatched_at
      ) VALUES (?, 'run_legacy_local', ?, 1, 'dispatched', 0, 1, ?, ?, ?, datetime('now'))`
    )
    .run(
      row.id,
      row.taskId,
      row.assigneeSessionId ?? null,
      row.creatorSessionId ?? null,
      row.creatorDispatchId ?? null
    )
}

describe('Bot provider session isolation and worker lineage invariants', () => {
  let tempRoot: string
  let db: OrchestrationDb
  let credentials: BotProviderCredentialStore
  let providers: BotProviderStore
  let providerBot: Bot
  const fakeKey = 'sk-ant-mock-iso-key'

  beforeEach(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'orca-bot-provider-iso-'))
    setSecretStore(createMockSecretStore())
    credentials = new BotProviderCredentialStore(tempRoot)
    providers = new BotProviderStore(tempRoot, credentials)
    const prov = await providers.create({
      displayName: 'Isolation Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages'
    })
    await credentials.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      apiKey: fakeKey
    })
    providerBot = makeBot({
      id: 'bot-iso-prov',
      folderWorkspaceId: 'fw-iso-prov',
      execution: { authMode: 'provider', providerId: prov.id }
    })
    db = new OrchestrationDb(':memory:')
  })

  afterEach(() => {
    try {
      db.close()
    } catch {
      // Already closed
    }
    setStructuredAgentSessionHost(null)
    _resetSecretStoreForTests()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('rejects mixed creation-isolated records with host launch evidence at both predicate and Bot delivery paths while allowing pure creation-isolated chats', async () => {
    const provWorkspace = folderWorkspaceKey(providerBot.folderWorkspaceId)
    const isolatedHomePath = join(tempRoot, 'bot-provider-profiles', providerBot.id, 'prov-1', 'ep')
    const mixedLaunchedId = '00000000-0000-4000-8000-00000000c401'
    const mixedAcquiredId = '00000000-0000-4000-8000-00000000c402'
    const pureCreationIsolatedId = '00000000-0000-4000-8000-00000000c403'

    const mixedLaunchedRecord = {
      sessionId: mixedLaunchedId,
      provider: 'claude',
      location: { executionHostId: 'local' as const, workspaceId: provWorkspace },
      accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, isolatedHomePath),
      launchedAccount: {
        fence: 1,
        accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, '/Users/host/.claude')
      }
    }
    const mixedAcquiredRecord = {
      sessionId: mixedAcquiredId,
      provider: 'claude',
      location: { executionHostId: 'local' as const, workspaceId: provWorkspace },
      accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, isolatedHomePath),
      acquiredAccount: {
        kind: 'claude',
        recipe: { route: 'managed', home: '/Users/host/.claude' }
      }
    }
    const pureCreationIsolatedRecord = {
      sessionId: pureCreationIsolatedId,
      provider: 'claude',
      location: { executionHostId: 'local' as const, workspaceId: provWorkspace },
      accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, isolatedHomePath)
    }

    expect(isReusableBotChatForProvider(providerBot, mixedLaunchedRecord)).toBe(false)
    expect(isReusableBotChatForProvider(providerBot, mixedAcquiredRecord)).toBe(false)
    expect(isReusableBotChatForProvider(providerBot, pureCreationIsolatedRecord)).toBe(true)
    expect(() =>
      assertReusableBotChatForProvider(providerBot, mixedLaunchedId, mixedLaunchedRecord)
    ).toThrowError(BotProviderError)

    let activeBot: Bot = { ...providerBot, chatSessionId: mixedLaunchedId }
    const records = new Map<string, typeof mixedLaunchedRecord | typeof pureCreationIsolatedRecord>(
      [
        [mixedLaunchedId, mixedLaunchedRecord],
        [pureCreationIsolatedId, pureCreationIsolatedRecord]
      ]
    )
    const closeChat = vi.fn(async () => ({ stopped: true, reason: undefined }))
    const createChat = vi.fn(async (_bot: Bot, sessionId: string) => {
      records.set(sessionId, {
        sessionId,
        provider: 'claude',
        location: { executionHostId: 'local' as const, workspaceId: provWorkspace },
        accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, isolatedHomePath)
      })
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal BotChatHost stub for botChatSessions reuse checks.
    const host = {
      deps: {
        store: {
          getConversation: (id: string) => records.get(id) ?? null,
          listConversations: () => [...records.values()],
          getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [...records.keys()] }),
          requireWritableRecord: (id: string) => records.get(id)!,
          isSessionTabVisible: () => true
        }
      },
      send: vi.fn(async () => ({ kind: 'sent', clientMessageId: 'msg-c4' })),
      waitForSendSettlement: vi.fn(async () => ({ kind: 'sent', clientMessageId: 'msg-c4' })),
      conversation: vi.fn(() => ({ journal: { items: [] }, queuedMessages: { list: () => [] } })),
      isSessionTabVisible: vi.fn(() => false),
      setSessionTabVisibility: vi.fn(async () => {}),
      setUserConversationName: vi.fn(async () => {})
    } as unknown as BotChatHost

    const chats = botChatSessions({
      bots: {
        list: () => [activeBot],
        setHome: async (_botId, _of, sessionId) => {
          activeBot = { ...activeBot, chatSessionId: sessionId }
          return activeBot
        }
      },
      host: async () => host,
      createChat,
      showTab: async () => {},
      closeChat,
      dropUnreadMail: async () => {}
    })

    const ensured = await chats.ensure(activeBot.id, 'owner')
    expect(ensured).not.toBe(mixedLaunchedId)
    expect(closeChat).toHaveBeenCalledWith(mixedLaunchedId)
    await expect(chats.sendToSession(activeBot.id, mixedLaunchedId, 'hello')).rejects.toThrowError(
      BotProviderError
    )
  })

  it('refuses resuming a previously isolated session under host authentication after its Bot switches to host_default', async () => {
    const switchedHostBot = makeBot({
      id: 'bot-switched-host',
      folderWorkspaceId: 'fw-switched-host',
      execution: { authMode: 'host_default' }
    })
    const resolver = createBotProviderSessionResolver({
      getBots: () => [switchedHostBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'profiles')
    })

    const isolatedRecord = {
      sessionId: '00000000-0000-4000-8000-00000000c501',
      provider: 'claude',
      location: {
        executionHostId: 'local' as const,
        workspaceId: folderWorkspaceKey(switchedHostBot.folderWorkspaceId)
      },
      accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, '/Users/host/.claude'),
      launchedAccount: {
        fence: 1,
        accountHome: agentSessionAccountHome(
          CLAUDE_STRUCTURED_AGENT,
          join(tempRoot, 'bot-provider-profiles', switchedHostBot.id, 'prov-old', 'ep')
        )
      }
    }
    await expect(resolver(isolatedRecord)).rejects.toThrowError(BotProviderError)

    const freshHostRecord = {
      sessionId: '00000000-0000-4000-8000-00000000c502',
      provider: 'claude',
      location: {
        executionHostId: 'local' as const,
        workspaceId: folderWorkspaceKey(switchedHostBot.folderWorkspaceId)
      },
      accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, '/Users/host/.claude')
    }
    expect(await resolver(freshHostRecord)).toBeNull()
  })

  it('rejects cold launches of existing host-authenticated chats with a Provider Bot plan while keeping fresh and previously isolated chats eligible', async () => {
    const provWorkspace = folderWorkspaceKey(providerBot.folderWorkspaceId)
    const resolver = createBotProviderSessionResolver({
      getBots: () => [providerBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'profiles')
    })

    await expect(
      resolver({
        sessionId: '00000000-0000-4000-8000-00000000c601',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: provWorkspace },
        accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, '/Users/host/.claude'),
        launchedAccount: {
          fence: 1,
          accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, '/Users/host/.claude')
        }
      })
    ).rejects.toThrowError(BotProviderError)

    await expect(
      resolver({
        sessionId: '00000000-0000-4000-8000-00000000c602',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: provWorkspace },
        accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, '/Users/host/.claude'),
        providerHandleChain: [
          {
            linkId: 'legacy-host-link',
            handle: claudeProviderHandle('11111111-1111-4111-8111-111111111111', null),
            origin: 'created',
            mintedAtFence: 1,
            observedAt: 1700000000000
          }
        ]
      })
    ).rejects.toThrowError(BotProviderError)

    const freshPlan = await resolver({
      sessionId: '00000000-0000-4000-8000-00000000c603',
      provider: 'claude',
      location: { executionHostId: 'local', workspaceId: provWorkspace },
      accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, '/Users/host/.claude'),
      providerHandleChain: []
    })
    expect(freshPlan?.envToInject.ANTHROPIC_API_KEY).toBe(fakeKey)

    const isolatedPlan = await resolver({
      sessionId: '00000000-0000-4000-8000-00000000c604',
      provider: 'claude',
      location: { executionHostId: 'local', workspaceId: provWorkspace },
      accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, '/Users/host/.claude'),
      launchedAccount: {
        fence: 1,
        accountHome: agentSessionAccountHome(
          CLAUDE_STRUCTURED_AGENT,
          join(tempRoot, 'bot-provider-profiles', providerBot.id, 'prov-1', 'ep')
        )
      },
      providerHandleChain: [
        {
          linkId: 'isolated-link',
          handle: claudeProviderHandle('22222222-2222-4222-8222-222222222222', null),
          origin: 'created',
          mintedAtFence: 1,
          observedAt: 1700000000000
        }
      ]
    })
    expect(isolatedPlan?.envToInject.ANTHROPIC_API_KEY).toBe(fakeKey)
  })

  it('resolves worker lineage and blocks worker-start when the coordinator is a /clear successor of a Provider Bot worker', async () => {
    const provSessionId = asOrcaSessionId('00000000-0000-4000-8000-00000000c701')
    const workerRootId = asOrcaSessionId('00000000-0000-4000-8000-00000000c702')
    const workerSuccessorId = asOrcaSessionId('00000000-0000-4000-8000-00000000c703')

    insertDispatchRow(db, {
      id: 'disp-c7-root-worker',
      taskId: 'task-c7-1',
      assigneeSessionId: workerRootId,
      creatorSessionId: provSessionId
    })

    const records = new Map<
      string,
      {
        sessionId: string
        provider: string
        location: { executionHostId: 'local'; workspaceId: string }
      }
    >([
      [
        provSessionId,
        {
          sessionId: provSessionId,
          provider: 'claude',
          location: {
            executionHostId: 'local',
            workspaceId: folderWorkspaceKey(providerBot.folderWorkspaceId)
          }
        }
      ],
      [
        workerRootId,
        {
          sessionId: workerRootId,
          provider: 'claude',
          location: { executionHostId: 'local', workspaceId: 'wt-ordinary-c7' }
        }
      ],
      [
        workerSuccessorId,
        {
          sessionId: workerSuccessorId,
          provider: 'claude',
          location: { executionHostId: 'local', workspaceId: 'wt-ordinary-c7' }
        }
      ]
    ])

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host store supplying getConversation and latestClearedFrom for clear-lineage tests.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getConversation: (id: string) => records.get(id) ?? null,
          latestClearedFrom: (id: string) => (id === workerSuccessorId ? workerRootId : null)
        }
      }
    } as unknown as StructuredAgentSessionHost)

    const lineage = createOrchestrationWorkerLineageLookup({
      getOrchestrationDb: () => db,
      getSessionWorkspaceId: (id) => records.get(id)?.location.workspaceId ?? null
    }).resolveWorkerLineage(workerSuccessorId)

    expect(lineage).toEqual({ status: 'resolved', creatorSessionId: provSessionId })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub for resolveWorkerStartWithBotProviderGate.
    const runtime = {
      bots: { list: () => [providerBot] },
      getOrchestrationDb: () => db,
      getTerminalPaneKey: () => null
    } as unknown as OrcaRuntimeService

    await expect(
      resolveWorkerStartWithBotProviderGate({
        runtime,
        from: formatOrcaSessionAddress(workerSuccessorId),
        callerSession: makeSessionCaller(workerSuccessorId, 'wt-ordinary-c7')
      })
    ).rejects.toThrowError(/Provider Bot/)
  })

  it('returns unresolved for worker lineage when the terminal root dispatch lacks a creator session or contains a cycle', () => {
    const hostSessionId = asOrcaSessionId('00000000-0000-4000-8000-00000000c801')
    const childWorkerNoRootCreator = asOrcaSessionId('00000000-0000-4000-8000-00000000c802')
    const cyclicWorker = asOrcaSessionId('00000000-0000-4000-8000-00000000c803')
    const validMultiHopWorker = asOrcaSessionId('00000000-0000-4000-8000-00000000c804')

    insertDispatchRow(db, {
      id: 'disp-c8-root-missing-creator',
      taskId: 'task-c8-root',
      assigneeSessionId: '00000000-0000-4000-8000-00000000c810',
      creatorSessionId: null
    })
    insertDispatchRow(db, {
      id: 'disp-c8-child-with-creator',
      taskId: 'task-c8-child',
      assigneeSessionId: childWorkerNoRootCreator,
      creatorSessionId: hostSessionId,
      creatorDispatchId: 'disp-c8-root-missing-creator'
    })

    insertDispatchRow(db, {
      id: 'disp-c8-cycle-a',
      taskId: 'task-c8-cycle-a',
      assigneeSessionId: cyclicWorker,
      creatorSessionId: hostSessionId,
      creatorDispatchId: 'disp-c8-cycle-b'
    })
    insertDispatchRow(db, {
      id: 'disp-c8-cycle-b',
      taskId: 'task-c8-cycle-b',
      assigneeSessionId: '00000000-0000-4000-8000-00000000c811',
      creatorSessionId: hostSessionId,
      creatorDispatchId: 'disp-c8-cycle-a'
    })

    insertDispatchRow(db, {
      id: 'disp-c8-valid-root',
      taskId: 'task-c8-valid-root',
      assigneeSessionId: '00000000-0000-4000-8000-00000000c812',
      creatorSessionId: hostSessionId
    })
    insertDispatchRow(db, {
      id: 'disp-c8-valid-child',
      taskId: 'task-c8-valid-child',
      assigneeSessionId: validMultiHopWorker,
      creatorSessionId: '00000000-0000-4000-8000-00000000c812',
      creatorDispatchId: 'disp-c8-valid-root'
    })

    const lookup = createOrchestrationWorkerLineageLookup({
      getOrchestrationDb: () => db,
      getSessionWorkspaceId: () => 'wt-ordinary-c8'
    })

    expect(lookup.resolveWorkerLineage(childWorkerNoRootCreator).status).toBe('unresolved')
    expect(lookup.resolveWorkerLineage(cyclicWorker).status).toBe('unresolved')
    expect(lookup.resolveWorkerLineage(validMultiHopWorker)).toEqual({
      status: 'resolved',
      creatorSessionId: hostSessionId
    })
  })
})
