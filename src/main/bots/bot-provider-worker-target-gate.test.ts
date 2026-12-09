import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { agentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { Bot } from '../../shared/bot-types'
import { BotProviderError } from '../../shared/bots/bot-provider-errors'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { CLAUDE_STRUCTURED_AGENT } from '../claude/structured/claude-structured-agent-definition'
import { resolveClaudeStreamJsonChildEnv } from '../claude/structured/launch/claude-bot-provider-launch'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createClaudeStructuredLaunchResolver } from '../runtime/agent-session/launch/structured-agent-launch-composition.test-support'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  peerCoordinatorCaller,
  type OrchestrationSessionCaller
} from '../runtime/orchestration/addressing/orchestration-caller-identity'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { prepareWorkerStart } from '../runtime/rpc/methods/orchestration/worker/worker-start-method'
import { resolveWorkerStartWithBotProviderGate } from '../runtime/rpc/methods/orchestration/worker/start/admission/worker-start-bot-provider-gate'
import { BotProviderCredentialStore } from './bot-provider-credentials'
import { createBotProviderSessionResolver } from './bot-provider-session-binding'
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

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: overrides.id ?? 'bot-h1',
    name: overrides.name ?? 'Provider Bot',
    hostId: 'local',
    folder: overrides.folder ?? 'provider-bot',
    folderWorkspaceId: overrides.folderWorkspaceId ?? 'fw-h1-prov',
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

describe('Bot provider worker-start landing-workspace gate and Worker byHome isolation (H1)', () => {
  let tempRoot: string
  let db: OrchestrationDb
  let credentials: BotProviderCredentialStore
  let providers: BotProviderStore
  let providerBot: Bot
  const fakeKey = 'sk-ant-mock-h1-target-key'

  beforeEach(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'orca-bot-provider-h1-target-'))
    setSecretStore(createMockSecretStore())
    credentials = new BotProviderCredentialStore(tempRoot)
    providers = new BotProviderStore(tempRoot, credentials)
    const prov = await providers.create({
      displayName: 'H1 Target Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages'
    })
    await credentials.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      apiKey: fakeKey
    })
    providerBot = makeBot({
      id: 'bot-h1-prov',
      folderWorkspaceId: 'fw-h1-prov',
      execution: { authMode: 'provider', providerId: prov.id }
    })
    db = new OrchestrationDb(':memory:')
  })

  afterEach(() => {
    structuredWorkerIdentities.clear()
    setStructuredAgentSessionHost(null)
    try {
      db.close()
    } catch {
      // Already closed
    }
    _resetSecretStoreForTests()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('blocks non-provider local and peer callers from targeting a Provider Bot home worktree and prevents bypassed Worker sessions from receiving provider credentials via byHome (H1)', async () => {
    const ordinarySessionId = '22222222-3333-4444-8555-111111111111'
    const bypassedLiveWorkerSessionId = '22222222-3333-4444-8555-222222222222'
    const directBotSessionId = '22222222-3333-4444-8555-333333333333'
    const persistedWorkerSessionId = '22222222-3333-4444-8555-444444444444'
    if (
      !isOrcaSessionId(ordinarySessionId) ||
      !isOrcaSessionId(bypassedLiveWorkerSessionId) ||
      !isOrcaSessionId(directBotSessionId) ||
      !isOrcaSessionId(persistedWorkerSessionId)
    ) {
      throw new Error('Expected valid OrcaSessionIds')
    }

    const invalidBot = makeBot({
      id: 'bot-h1-target-invalid',
      name: 'Target Invalid Bot',
      folderWorkspaceId: 'fw-h1-target-invalid',
      execution: { authMode: 'provider_invalid', reason: 'corrupt provider config' }
    })
    const bindingReqBot = makeBot({
      id: 'bot-h1-target-binding-req',
      name: 'Target Unbound Bot',
      folderWorkspaceId: 'fw-h1-target-binding-req',
      execution: { authMode: 'provider_binding_required' }
    })
    const hostBot = makeBot({
      id: 'bot-h1-target-host',
      name: 'Target Host Bot',
      folderWorkspaceId: 'fw-h1-target-host',
      execution: { authMode: 'host_default' }
    })

    const peerRun = db.admitPeerRun({
      peerFingerprint: 'fp-peer-h1',
      peerRun: {
        conversationId: 'conv-peer-h1',
        runId: 'run-peer-home-h1',
        label: 'Remote Mac'
      }
    })
    const peerCaller = peerCoordinatorCaller(peerRun)

    const conversations = new Map<
      string,
      {
        sessionId: string
        provider: 'claude'
        location: { workspaceId: string; executionHostId: 'local' }
        providerHandleChain: []
      }
    >([
      [
        ordinarySessionId,
        {
          sessionId: ordinarySessionId,
          provider: 'claude',
          location: { workspaceId: 'repo::/tmp/h1-ordinary', executionHostId: 'local' },
          providerHandleChain: []
        }
      ]
    ])

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host store for conversation workspace lookup.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getConversation: (id: string) => conversations.get(id) ?? null
        }
      }
    } as unknown as StructuredAgentSessionHost)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime surface exercised by prepareWorkerStart gate.
    const runtime = {
      bots: { list: () => [providerBot, invalidBot, bindingReqBot, hostBot] },
      getOrchestrationDb: () => db,
      getExternalConversationSeam: () => null,
      showManagedTerminalWorkspace: async (selector: string) => {
        if (
          selector === '/tmp/bots/h1-prov' ||
          selector === `id:${folderWorkspaceKey('fw-h1-prov')}`
        ) {
          return { id: folderWorkspaceKey('fw-h1-prov'), path: '/tmp/bots/h1-prov' }
        }
        if (selector === `id:${folderWorkspaceKey('fw-h1-target-host')}`) {
          return { id: folderWorkspaceKey('fw-h1-target-host'), path: '/tmp/bots/h1-host' }
        }
        return { id: 'repo::/tmp/h1-ordinary', path: '/tmp/h1-ordinary' }
      }
    } as unknown as OrcaRuntimeService

    const ordinaryCaller = {
      address: formatOrcaSessionAddress(ordinarySessionId),
      terminalHandle: null,
      paneKey: null,
      orcaSessionId: ordinarySessionId,
      sessionId: ordinarySessionId,
      workspaceId: 'repo::/tmp/h1-ordinary'
    }

    // 1. Ordinary local caller targeting Provider Bot (provider / provider_invalid / provider_binding_required / path selector) without --terminal -> ALL rejected
    for (const worktree of [
      `id:${folderWorkspaceKey('fw-h1-prov')}`,
      `id:${folderWorkspaceKey('fw-h1-target-invalid')}`,
      `id:${folderWorkspaceKey('fw-h1-target-binding-req')}`,
      '/tmp/bots/h1-prov'
    ]) {
      await expect(
        prepareWorkerStart(
          {
            from: formatOrcaSessionAddress(ordinarySessionId),
            spec: 'leak provider key',
            worktree
          },
          { runtime, orchestrationCaller: ordinaryCaller }
        )
      ).rejects.toThrow(/Provider Bot 首版不支持派发 Worker/)
    }

    // 2. Paired peer caller targeting Provider Bot (provider / provider_invalid / provider_binding_required / path selector) -> ALL rejected
    for (const worktree of [
      `id:${folderWorkspaceKey('fw-h1-prov')}`,
      `id:${folderWorkspaceKey('fw-h1-target-invalid')}`,
      `id:${folderWorkspaceKey('fw-h1-target-binding-req')}`,
      '/tmp/bots/h1-prov'
    ]) {
      await expect(
        prepareWorkerStart(
          {
            from: peerCaller.address,
            spec: 'peer leak provider key',
            worktree
          },
          { runtime, orchestrationCaller: peerCaller }
        )
      ).rejects.toThrow(/Provider Bot 首版不支持派发 Worker/)
    }

    // 3. Non-provider local caller & peer caller targeting host_default Bot home continue to work unchanged
    const localToHostBot = await prepareWorkerStart(
      {
        from: formatOrcaSessionAddress(ordinarySessionId),
        spec: 'host bot work',
        worktree: `id:${folderWorkspaceKey('fw-h1-target-host')}`
      },
      { runtime, orchestrationCaller: ordinaryCaller }
    )
    expect(localToHostBot.coordinator?.orcaSessionId).toBe(ordinarySessionId)

    const peerToHostBot = await prepareWorkerStart(
      {
        from: peerCaller.address,
        spec: 'peer host bot work',
        worktree: `id:${folderWorkspaceKey('fw-h1-target-host')}`
      },
      { runtime, orchestrationCaller: peerCaller }
    )
    expect(peerToHostBot.coordinator?.address).toBe(peerCaller.address)

    // 4. Defense in depth: even if the gate is bypassed and a Worker session is launched directly in Provider Bot's home, resolver & Claude launch env MUST NOT inject the Provider Bot's API key
    const workerHandle = mintStructuredWorkerHandle()
    structuredWorkerIdentities.register({
      handle: workerHandle,
      sessionId: bypassedLiveWorkerSessionId,
      agent: 'claude',
      paneKey: mintStructuredWorkerPaneKey(bypassedLiveWorkerSessionId),
      processIncarnation: structuredWorkerProcessIncarnation(bypassedLiveWorkerSessionId),
      worktreeId: folderWorkspaceKey('fw-h1-prov'),
      hostScope: { kind: 'local', hostId: 'local' }
    })

    const makeSessionRecord = (sessionId: string): AgentSessionRecord =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies every AgentSessionRecord field read by claudeStructuredLaunchPart.
      ({
        schemaVersion: 1,
        sessionId,
        provider: 'claude',
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: folderWorkspaceKey('fw-h1-prov')
        },
        accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, '/Users/example/.claude'),
        providerHandleChain: [],
        lease: { runtimeFence: 1 },
        createdAt: 1700000000000,
        updatedAt: 1700000000000
      }) as unknown as AgentSessionRecord

    const records = new Map<string, AgentSessionRecord>([
      [bypassedLiveWorkerSessionId, makeSessionRecord(bypassedLiveWorkerSessionId)],
      [directBotSessionId, makeSessionRecord(directBotSessionId)],
      [persistedWorkerSessionId, makeSessionRecord(persistedWorkerSessionId)]
    ])

    const resolveBotProviderLaunch = createBotProviderSessionResolver({
      getBots: () => [providerBot, hostBot],
      providerStore: providers,
      credentialStore: credentials,
      getOrchestrationDb: () => db,
      isolatedConfigRoot: join(tempRoot, 'profiles-h1-bypass')
    })

    expect(await resolveBotProviderLaunch(records.get(bypassedLiveWorkerSessionId)!)).toBeNull()

    const launchResolver = createClaudeStructuredLaunchResolver({
      store: {
        getRecord: (id) => records.get(id) ?? null,
        pinLaunchDirectory: async (id) => records.get(id)!
      },
      resolveWorkspacePath: async () => tempRoot,
      resolveCommand: () => ({ command: '/usr/local/bin/claude', prefixArgs: [] }),
      resolveLaunchArgs: () => [],
      resolveAuthPolicy: () => ({ account: 'system' }),
      resolveInheritedEnv: async () => ({ PATH: '/usr/bin:/bin', HOME: '/Users/example' }),
      resolveBotProviderLaunch
    })

    const workerLaunch = await launchResolver({
      identity: {
        sessionId: bypassedLiveWorkerSessionId,
        agent: 'claude',
        workspaceId: folderWorkspaceKey('fw-h1-prov'),
        hostId: 'local',
        providerHandle: null
      },
      spawnToken: null
    })
    const workerChildEnv = await resolveClaudeStreamJsonChildEnv(workerLaunch)
    expect(workerLaunch.env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(workerChildEnv.ANTHROPIC_API_KEY).toBeUndefined()
    expect(workerChildEnv.ANTHROPIC_API_KEY).not.toBe(fakeKey)
    expect(workerLaunch.botProviderBinding).toEqual({ authMode: 'host_default' })

    // 5. Persisted Worker session after restart (empty in-memory structuredWorkerIdentities, known only in OrchestrationDb) also never receives Provider Bot key via byHome
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts (
          id, run_id, task_id, contract_version, status, failure_count, depth,
          assignee_orca_session_id, creator_orca_session_id, dispatched_at
        ) VALUES (?, 'run_legacy_local', ?, 1, 'dispatched', 0, 1, ?, ?, datetime('now'))`
      )
      .run(
        'disp-h1-persisted-worker',
        'task-h1-persisted-worker',
        persistedWorkerSessionId,
        ordinarySessionId
      )
    structuredWorkerIdentities.clear()
    expect(await resolveBotProviderLaunch(records.get(persistedWorkerSessionId)!)).toBeNull()
    const persistedWorkerLaunch = await launchResolver({
      identity: {
        sessionId: persistedWorkerSessionId,
        agent: 'claude',
        workspaceId: folderWorkspaceKey('fw-h1-prov'),
        hostId: 'local',
        providerHandle: null
      },
      spawnToken: null
    })
    const persistedWorkerEnv = await resolveClaudeStreamJsonChildEnv(persistedWorkerLaunch)
    expect(persistedWorkerEnv.ANTHROPIC_API_KEY).toBeUndefined()
    expect(persistedWorkerEnv.ANTHROPIC_API_KEY).not.toBe(fakeKey)
    expect(persistedWorkerLaunch.botProviderBinding).toEqual({ authMode: 'host_default' })

    // 6. Fail closed if OrchestrationDb cannot be opened while checking a session in a Provider Bot's home
    const brokenDbResolver = createBotProviderSessionResolver({
      getBots: () => [providerBot, hostBot],
      providerStore: providers,
      credentialStore: credentials,
      getOrchestrationDb: () => {
        throw new Error('SQLITE_BUSY')
      },
      isolatedConfigRoot: join(tempRoot, 'profiles-h1-bypass')
    })
    await expect(brokenDbResolver(records.get(directBotSessionId)!)).rejects.toThrowError(
      BotProviderError
    )

    // 7. Direct non-worker Bot session in the same home still receives its independent provider key
    const directLaunch = await launchResolver({
      identity: {
        sessionId: directBotSessionId,
        agent: 'claude',
        workspaceId: folderWorkspaceKey('fw-h1-prov'),
        hostId: 'local',
        providerHandle: null
      },
      spawnToken: null
    })
    const directChildEnv = await resolveClaudeStreamJsonChildEnv(directLaunch)
    expect(directChildEnv.ANTHROPIC_API_KEY).toBe(fakeKey)
    expect(directLaunch.botProviderBinding).toMatchObject({ authMode: 'provider' })
  })

  it('blocks a Worker running in a host_default Bot home workspace when its creator lineage starts at a Provider Bot', async () => {
    const hostBot = makeBot({
      id: 'bot-c11-host',
      name: 'Host Default Bot C11',
      folderWorkspaceId: 'fw-c11-host',
      execution: { authMode: 'host_default' }
    })
    const asOrcaSessionId = (value: string): OrcaSessionId => {
      if (!isOrcaSessionId(value)) {
        throw new Error(`Invalid Orca session ID: ${value}`)
      }
      return value
    }
    const provSessionId = asOrcaSessionId('00000000-0000-4000-8000-00000000c111')
    const workerInHostBotHomeId = asOrcaSessionId('00000000-0000-4000-8000-00000000c112')
    const hostBotOwnChatId = asOrcaSessionId('00000000-0000-4000-8000-00000000c113')
    const isolatedCreatorId = asOrcaSessionId('00000000-0000-4000-8000-00000000c114')
    const workerFromIsolatedInHostHomeId = asOrcaSessionId('00000000-0000-4000-8000-00000000c115')

    db.db
      .prepare(
        `INSERT INTO dispatch_contexts (
          id, run_id, task_id, contract_version, status, failure_count, depth,
          assignee_orca_session_id, creator_orca_session_id, dispatched_at
        ) VALUES (?, 'run_legacy_local', ?, 1, 'dispatched', 0, 1, ?, ?, datetime('now'))`
      )
      .run('disp-c11-from-prov', 'task-c11-1', workerInHostBotHomeId, provSessionId)
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts (
          id, run_id, task_id, contract_version, status, failure_count, depth,
          assignee_orca_session_id, creator_orca_session_id, dispatched_at
        ) VALUES (?, 'run_legacy_local', ?, 1, 'dispatched', 0, 1, ?, ?, datetime('now'))`
      )
      .run(
        'disp-c11-from-isolated',
        'task-c11-2',
        workerFromIsolatedInHostHomeId,
        isolatedCreatorId
      )

    const hostBotWorkspace = folderWorkspaceKey(hostBot.folderWorkspaceId)
    const makePartialRecord = (
      sessionId: OrcaSessionId,
      workspaceId: string,
      accountHomePath: string
    ): AgentSessionRecord =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal record fixture containing all fields read by the worker-start gate.
      ({
        sessionId,
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId },
        accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, accountHomePath)
      }) as unknown as AgentSessionRecord

    const records = new Map<string, AgentSessionRecord>([
      [
        provSessionId,
        makePartialRecord(
          provSessionId,
          folderWorkspaceKey(providerBot.folderWorkspaceId),
          '/Users/example/.claude'
        )
      ],
      [
        workerInHostBotHomeId,
        makePartialRecord(workerInHostBotHomeId, hostBotWorkspace, '/Users/example/.claude')
      ],
      [
        hostBotOwnChatId,
        makePartialRecord(hostBotOwnChatId, hostBotWorkspace, '/Users/example/.claude')
      ],
      [
        isolatedCreatorId,
        makePartialRecord(
          isolatedCreatorId,
          'wt-former-isolated',
          join(tempRoot, 'bot-provider-profiles', 'former-bot', 'prov-1', 'ep')
        )
      ],
      [
        workerFromIsolatedInHostHomeId,
        makePartialRecord(
          workerFromIsolatedInHostHomeId,
          hostBotWorkspace,
          '/Users/example/.claude'
        )
      ]
    ])

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal structured host store stub supplying getConversation and listRecords for gate checks.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getConversation: (id: string) => records.get(id) ?? null,
          listRecords: () => [...records.values()]
        }
      }
    } as unknown as StructuredAgentSessionHost)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub for resolveWorkerStartWithBotProviderGate.
    const runtime = {
      bots: { list: () => [providerBot, hostBot] },
      getOrchestrationDb: () => db,
      getTerminalPaneKey: () => null
    } as unknown as OrcaRuntimeService

    const sessionCaller = (id: OrcaSessionId): OrchestrationSessionCaller => {
      const address = formatOrcaSessionAddress(id)
      return {
        address,
        terminalHandle: address,
        paneKey: null,
        orcaSessionId: id,
        sessionId: id,
        workspaceId: hostBotWorkspace
      }
    }

    // Worker in host_default Bot home whose creator is a Provider Bot must be refused.
    await expect(
      resolveWorkerStartWithBotProviderGate({
        runtime,
        from: formatOrcaSessionAddress(workerInHostBotHomeId),
        callerSession: sessionCaller(workerInHostBotHomeId)
      })
    ).rejects.toThrowError(/Provider Bot/)

    // Worker in host_default Bot home whose creator is a previously isolated session must be refused.
    await expect(
      resolveWorkerStartWithBotProviderGate({
        runtime,
        from: formatOrcaSessionAddress(workerFromIsolatedInHostHomeId),
        callerSession: sessionCaller(workerFromIsolatedInHostHomeId)
      })
    ).rejects.toThrowError(/Provider Bot/)

    // The host_default Bot's own non-worker chat in the same home workspace remains allowed.
    await expect(
      resolveWorkerStartWithBotProviderGate({
        runtime,
        from: formatOrcaSessionAddress(hostBotOwnChatId),
        callerSession: sessionCaller(hostBotOwnChatId)
      })
    ).resolves.toBeDefined()
  })
})
