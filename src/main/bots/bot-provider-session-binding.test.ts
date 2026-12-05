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
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { structuredWorkerIdentities } from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { createRuntimeBotProviderSessionResolver } from '../runtime/agent-session/installation/runtime-structured-agent-session-bootstrap'
import { assertExplicitWorkerUsable } from '../runtime/rpc/methods/orchestration/worker/start/placement/explicit-worker-terminal-validation'
import { prepareWorkerStart } from '../runtime/rpc/methods/orchestration/worker/worker-start-method'
import { botChatSessions, type BotChatHost } from './bot-chat-session'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { agentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { CLAUDE_STRUCTURED_AGENT } from '../claude/structured/claude-structured-agent-definition'
import { BotProviderCredentialStore } from './bot-provider-credentials'
import { BotProviderStore } from './bot-provider-store'
import { createBotProviderSessionResolver } from './bot-provider-session-binding'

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
    name: overrides.name ?? 'Lineage Bot',
    hostId: 'local',
    folder: overrides.folder ?? 'lineage-bot',
    folderWorkspaceId: overrides.folderWorkspaceId ?? 'fw-h1',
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
    followUpOfDispatchId?: string | null
    retryOfDispatchId?: string | null
    worktreeId?: string | null
  }
): void {
  db.db
    .prepare(
      `INSERT INTO dispatch_contexts (
        id, run_id, task_id, contract_version, status, failure_count, depth,
        assignee_orca_session_id, creator_orca_session_id,
        creator_dispatch_id, follow_up_of_dispatch_id, retry_of_dispatch_id,
        dispatched_at
      ) VALUES (?, 'run_legacy_local', ?, 1, 'dispatched', 0, 1, ?, ?, ?, ?, ?, datetime('now'))`
    )
    .run(
      row.id,
      row.taskId,
      row.assigneeSessionId ?? null,
      row.creatorSessionId ?? null,
      row.creatorDispatchId ?? null,
      row.followUpOfDispatchId ?? null,
      row.retryOfDispatchId ?? null
    )
  if (row.worktreeId) {
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, updated_at)
         VALUES (?, 'ready', ?, datetime('now'))`
      )
      .run(row.id, row.worktreeId)
  }
}

describe('Bot provider worker lineage with real OrchestrationDb SQL (H1)', () => {
  let tempRoot: string
  let db: OrchestrationDb
  let credentials: BotProviderCredentialStore
  let providers: BotProviderStore
  let providerBot: Bot
  const fakeKey = 'sk-ant-mock-h1-lineage-key'

  beforeEach(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'orca-bot-provider-h1-'))
    setSecretStore(createMockSecretStore())
    credentials = new BotProviderCredentialStore(tempRoot)
    providers = new BotProviderStore(tempRoot, credentials)
    const prov = await providers.create({
      displayName: 'H1 Provider',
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
    try {
      db.close()
    } catch {
      // Already closed in SQL error tests
    }
    _resetSecretStoreForTests()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('resolves direct Bot home sessions without OrchestrationDb, keeps ordinary sessions unaffected, and fails closed on orphaned provider-isolated records (S1)', async () => {
    const resolver = createBotProviderSessionResolver({
      getBots: () => [providerBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'profiles')
    })

    // 1. Direct provider Bot home session resolves normally without needing OrchestrationDb
    const directPlan = await resolver({
      sessionId: 'sess-direct-bot',
      provider: 'claude',
      location: { executionHostId: 'local', workspaceId: folderWorkspaceKey('fw-h1-prov') }
    })
    expect(directPlan?.envToInject.ANTHROPIC_API_KEY).toBe(fakeKey)

    // 2. Ordinary non-bot session in another worktree never inherits provider key
    expect(
      await resolver({
        sessionId: 'sess-ordinary-user',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: 'repo::/tmp/shared-worktree' }
      })
    ).toBeNull()

    // 3. Previously provider-isolated session whose Bot cannot be resolved fails closed (never falls back to host auth)
    await expect(
      resolver({
        sessionId: 'sess-orphaned-isolated',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: 'repo::/tmp/orphaned-wt' },
        accountHome: { path: join(tempRoot, 'bot-provider-profiles', 'bot-deleted', 'prov-1') }
      })
    ).rejects.toThrowError(BotProviderError)

    // 4. Runtime resolver also resolves direct Bot sessions and leaves ordinary sessions untouched
    const runtimeResolver = createRuntimeBotProviderSessionResolver({
      getBots: () => [providerBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'profiles')
    })
    expect(
      await runtimeResolver({
        sessionId: 'sess-ordinary-runtime',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: 'repo::/tmp/ordinary-runtime' }
      })
    ).toBeNull()
    const runtimeDirect = await runtimeResolver({
      sessionId: 'sess-direct-runtime',
      provider: 'claude',
      location: { executionHostId: 'local', workspaceId: folderWorkspaceKey('fw-h1-prov') }
    })
    expect(runtimeDirect?.envToInject.ANTHROPIC_API_KEY).toBe(fakeKey)
  })

  it('blocks provider Bot and unresolved-lineage coordinators from dispatching to pre-existing host-authenticated PTYs while preserving host_default and ordinary PTY dispatch (N1)', async () => {
    const botHomeSessionId = '88888888-8888-4888-8888-888888888888'
    const botWorkerSessionId = '99999999-9999-4999-8999-999999999999'
    const unresolvedSessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const hostBotSessionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const ordinarySessionId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    if (
      !isOrcaSessionId(botHomeSessionId) ||
      !isOrcaSessionId(botWorkerSessionId) ||
      !isOrcaSessionId(unresolvedSessionId) ||
      !isOrcaSessionId(hostBotSessionId) ||
      !isOrcaSessionId(ordinarySessionId)
    ) {
      throw new Error('Expected valid OrcaSessionIds')
    }

    const hostBot = makeBot({
      id: 'bot-n1-host',
      name: 'Host Default Bot',
      folderWorkspaceId: 'fw-n1-host',
      execution: { authMode: 'host_default' }
    })

    insertDispatchRow(db, {
      id: 'disp-n1-bot-worker',
      taskId: 'task-n1-bot-worker',
      assigneeSessionId: botWorkerSessionId,
      creatorSessionId: botHomeSessionId
    })
    insertDispatchRow(db, {
      id: 'disp-n1-broken-lineage',
      taskId: 'task-n1-broken-lineage',
      assigneeSessionId: unresolvedSessionId,
      creatorDispatchId: 'disp-missing-parent-n1'
    })

    const conversations = new Map<string, { location: { workspaceId: string } }>([
      [botHomeSessionId, { location: { workspaceId: folderWorkspaceKey('fw-h1-prov') } }],
      [botWorkerSessionId, { location: { workspaceId: 'repo::/tmp/n1-wt' } }],
      [unresolvedSessionId, { location: { workspaceId: 'repo::/tmp/n1-wt' } }],
      [hostBotSessionId, { location: { workspaceId: folderWorkspaceKey('fw-n1-host') } }],
      [ordinarySessionId, { location: { workspaceId: 'repo::/tmp/n1-wt' } }]
    ])

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host store for conversation workspace lookup.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getConversation: (id: string) => conversations.get(id) ?? null
        }
      }
    } as unknown as StructuredAgentSessionHost)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime surface exercised by assertExplicitWorkerUsable.
    const runtime = {
      bots: { list: () => [providerBot, hostBot] },
      showTerminal: async (selector: string) => {
        if (selector === 'term_host_pty') {
          return { handle: 'term_host_pty', worktreeId: 'repo::/tmp/n1-wt' }
        }
        if (selector === 'term_ordinary_caller') {
          return { handle: 'term_ordinary_caller', worktreeId: 'repo::/tmp/n1-wt' }
        }
        throw new Error(`Unexpected terminal selector: ${selector}`)
      },
      getTerminalPaneKey: (selector: string) => `pane:${selector}`,
      isTerminalRunningAgent: async () => true
    } as unknown as OrcaRuntimeService

    const ptyTarget = {
      address: 'term_host_pty',
      terminalHandle: 'term_host_pty',
      paneKey: 'pane:term_host_pty',
      orcaSessionId: null
    } as const

    try {
      // 1. Provider Bot home coordinator -> pre-existing host PTY must be rejected
      await expect(
        assertExplicitWorkerUsable({
          runtime,
          db,
          terminal: ptyTarget,
          from: formatOrcaSessionAddress(botHomeSessionId),
          coordinator: {
            address: formatOrcaSessionAddress(botHomeSessionId),
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: botHomeSessionId
          },
          resolvedWorktreeId: 'repo::/tmp/n1-wt'
        })
      ).rejects.toMatchObject({ code: 'agent_unconfigured' } satisfies Partial<OrchestrationError>)

      // 2. Provider Bot spawned worker -> pre-existing host PTY must be rejected
      await expect(
        assertExplicitWorkerUsable({
          runtime,
          db,
          terminal: ptyTarget,
          from: formatOrcaSessionAddress(botWorkerSessionId),
          coordinator: {
            address: formatOrcaSessionAddress(botWorkerSessionId),
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: botWorkerSessionId
          },
          resolvedWorktreeId: 'repo::/tmp/n1-wt'
        })
      ).rejects.toMatchObject({ code: 'agent_unconfigured' } satisfies Partial<OrchestrationError>)

      // 3. Coordinator with broken/unresolved worker lineage -> must fail closed (not fail-open)
      await expect(
        assertExplicitWorkerUsable({
          runtime,
          db,
          terminal: ptyTarget,
          from: formatOrcaSessionAddress(unresolvedSessionId),
          coordinator: {
            address: formatOrcaSessionAddress(unresolvedSessionId),
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: unresolvedSessionId
          },
          resolvedWorktreeId: 'repo::/tmp/n1-wt'
        })
      ).rejects.toMatchObject({ code: 'agent_unconfigured' } satisfies Partial<OrchestrationError>)

      // 4. host_default Bot -> pre-existing PTY continues to work normally
      await expect(
        assertExplicitWorkerUsable({
          runtime,
          db,
          terminal: ptyTarget,
          from: formatOrcaSessionAddress(hostBotSessionId),
          coordinator: {
            address: formatOrcaSessionAddress(hostBotSessionId),
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: hostBotSessionId
          },
          resolvedWorktreeId: 'repo::/tmp/n1-wt'
        })
      ).resolves.toBeUndefined()

      // 5. Ordinary non-bot structured chat -> pre-existing PTY continues to work normally
      await expect(
        assertExplicitWorkerUsable({
          runtime,
          db,
          terminal: ptyTarget,
          from: formatOrcaSessionAddress(ordinarySessionId),
          coordinator: {
            address: formatOrcaSessionAddress(ordinarySessionId),
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: ordinarySessionId
          },
          resolvedWorktreeId: 'repo::/tmp/n1-wt'
        })
      ).resolves.toBeUndefined()

      // 6. Ordinary PTY coordinator -> pre-existing PTY continues to work normally
      await expect(
        assertExplicitWorkerUsable({
          runtime,
          db,
          terminal: ptyTarget,
          from: 'term_ordinary_caller',
          coordinator: {
            address: 'term_ordinary_caller',
            terminalHandle: 'term_ordinary_caller',
            paneKey: 'pane:term_ordinary_caller',
            orcaSessionId: null
          },
          resolvedWorktreeId: 'repo::/tmp/n1-wt'
        })
      ).resolves.toBeUndefined()
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  it('blocks all worker-start variants and sameBotHome chat reuse for provider bots and unresolved lineage while keeping host_default and ordinary callers working (S1)', async () => {
    const provBotHomeSessionId = '11111111-2222-4333-8444-111111111111'
    const provSameHomeChatId = '11111111-2222-4333-8444-222222222222'
    const invalidBotSessionId = '11111111-2222-4333-8444-333333333333'
    const bindingReqBotSessionId = '11111111-2222-4333-8444-444444444444'
    const brokenLineageSessionId = '11111111-2222-4333-8444-555555555555'
    const coldRestartCallerId = '11111111-2222-4333-8444-666666666666'
    const hostBotSessionId = '11111111-2222-4333-8444-777777777777'
    const ordinarySessionId = '11111111-2222-4333-8444-888888888888'
    if (
      !isOrcaSessionId(provBotHomeSessionId) ||
      !isOrcaSessionId(provSameHomeChatId) ||
      !isOrcaSessionId(invalidBotSessionId) ||
      !isOrcaSessionId(bindingReqBotSessionId) ||
      !isOrcaSessionId(brokenLineageSessionId) ||
      !isOrcaSessionId(coldRestartCallerId) ||
      !isOrcaSessionId(hostBotSessionId) ||
      !isOrcaSessionId(ordinarySessionId)
    ) {
      throw new Error('Expected valid OrcaSessionIds')
    }

    const invalidBot = makeBot({
      id: 'bot-s1-invalid',
      name: 'Invalid Provider Bot',
      folderWorkspaceId: 'fw-s1-invalid',
      execution: { authMode: 'provider_invalid', reason: 'missing providerId' }
    })
    const bindingReqBot = makeBot({
      id: 'bot-s1-binding-req',
      name: 'Unbound Provider Bot',
      folderWorkspaceId: 'fw-s1-binding-req',
      execution: { authMode: 'provider_binding_required' }
    })
    const hostBot = makeBot({
      id: 'bot-s1-host',
      name: 'Host Default Bot',
      folderWorkspaceId: 'fw-s1-host',
      execution: { authMode: 'host_default' }
    })

    insertDispatchRow(db, {
      id: 'disp-s1-broken',
      taskId: 'task-s1-broken',
      assigneeSessionId: brokenLineageSessionId,
      creatorDispatchId: 'disp-s1-nonexistent-parent'
    })

    const conversations = new Map<
      string,
      {
        sessionId: string
        provider: 'claude'
        location: { workspaceId: string; executionHostId: 'local' }
        accountHome?: { path: string }
        providerHandleChain: []
      }
    >([
      [
        provBotHomeSessionId,
        {
          sessionId: provBotHomeSessionId,
          provider: 'claude',
          location: { workspaceId: folderWorkspaceKey('fw-h1-prov'), executionHostId: 'local' },
          providerHandleChain: []
        }
      ],
      [
        provSameHomeChatId,
        {
          sessionId: provSameHomeChatId,
          provider: 'claude',
          location: { workspaceId: folderWorkspaceKey('fw-h1-prov'), executionHostId: 'local' },
          providerHandleChain: []
        }
      ],
      [
        invalidBotSessionId,
        {
          sessionId: invalidBotSessionId,
          provider: 'claude',
          location: { workspaceId: folderWorkspaceKey('fw-s1-invalid'), executionHostId: 'local' },
          providerHandleChain: []
        }
      ],
      [
        bindingReqBotSessionId,
        {
          sessionId: bindingReqBotSessionId,
          provider: 'claude',
          location: {
            workspaceId: folderWorkspaceKey('fw-s1-binding-req'),
            executionHostId: 'local'
          },
          providerHandleChain: []
        }
      ],
      [
        brokenLineageSessionId,
        {
          sessionId: brokenLineageSessionId,
          provider: 'claude',
          location: { workspaceId: 'repo::/tmp/s1-wt', executionHostId: 'local' },
          providerHandleChain: []
        }
      ],
      [
        hostBotSessionId,
        {
          sessionId: hostBotSessionId,
          provider: 'claude',
          location: { workspaceId: folderWorkspaceKey('fw-s1-host'), executionHostId: 'local' },
          providerHandleChain: []
        }
      ],
      [
        ordinarySessionId,
        {
          sessionId: ordinarySessionId,
          provider: 'claude',
          location: { workspaceId: 'repo::/tmp/s1-ordinary', executionHostId: 'local' },
          providerHandleChain: []
        }
      ]
    ])

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host store for conversation lookup and chat admission.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getConversation: (id: string) => conversations.get(id) ?? null,
          getRecord: (id: string) => conversations.get(id) ?? null,
          listConversations: () => [...conversations.values()],
          getVisibleSessionTabIndex: () => ({
            present: true,
            sessionIds: [...conversations.keys()]
          }),
          isSessionTabVisible: () => true
        }
      }
    } as unknown as StructuredAgentSessionHost)

    let activeDb: OrchestrationDb | null = db
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime surface exercised by prepareWorkerStart and assertExplicitWorkerUsable.
    const runtime = {
      bots: { list: () => [providerBot, invalidBot, bindingReqBot, hostBot] },
      getOrchestrationDb: () => {
        if (!activeDb) {
          throw new Error('SQLITE_BUSY: db unavailable after restart')
        }
        return activeDb
      },
      getExternalConversationSeam: () => null,
      ensureStructuredAgentSessionHost: async () => {},
      getTerminalPaneKey: () => null,
      showTerminal: async (selector: string) => ({
        handle: selector,
        worktreeId: 'repo::/tmp/s1-wt'
      }),
      isTerminalRunningAgent: async () => true
    } as unknown as OrcaRuntimeService

    const sessionCaller = (id: OrcaSessionId, workspaceId: string) => ({
      address: formatOrcaSessionAddress(id),
      terminalHandle: null,
      paneKey: null,
      orcaSessionId: id,
      sessionId: id,
      workspaceId
    })

    try {
      // 1. Provider Bot: --worktree current, --worktree new-child, --on, --terminal PTY, --terminal existing chat -> ALL rejected with actionable message
      for (const variant of [
        { worktree: 'current' },
        { worktree: 'new-child' },
        { on: 'paired-host-1', worktree: 'new-top-level' },
        { terminal: 'term_host_pty' },
        { terminal: formatOrcaSessionAddress(provSameHomeChatId) }
      ]) {
        await expect(
          prepareWorkerStart(
            {
              from: formatOrcaSessionAddress(provBotHomeSessionId),
              spec: 'do work',
              ...variant
            },
            {
              runtime,
              orchestrationCaller: sessionCaller(
                provBotHomeSessionId,
                folderWorkspaceKey('fw-h1-prov')
              )
            }
          )
        ).rejects.toThrow(/Provider Bot 首版不支持派发 Worker/)
      }

      // 2. provider_invalid & provider_binding_required Bots -> rejected at the single gate
      await expect(
        prepareWorkerStart(
          {
            from: formatOrcaSessionAddress(invalidBotSessionId),
            spec: 'do work',
            worktree: 'current'
          },
          {
            runtime,
            orchestrationCaller: sessionCaller(
              invalidBotSessionId,
              folderWorkspaceKey('fw-s1-invalid')
            )
          }
        )
      ).rejects.toThrow(/Provider Bot 首版不支持派发 Worker/)

      await expect(
        prepareWorkerStart(
          {
            from: formatOrcaSessionAddress(bindingReqBotSessionId),
            spec: 'do work',
            worktree: 'current'
          },
          {
            runtime,
            orchestrationCaller: sessionCaller(
              bindingReqBotSessionId,
              folderWorkspaceKey('fw-s1-binding-req')
            )
          }
        )
      ).rejects.toThrow(/Provider Bot 首版不支持派发 Worker/)

      // 3. Broken/unresolved lineage -> rejected at the single gate
      await expect(
        prepareWorkerStart(
          {
            from: formatOrcaSessionAddress(brokenLineageSessionId),
            spec: 'helper work',
            worktree: 'current'
          },
          {
            runtime,
            orchestrationCaller: sessionCaller(brokenLineageSessionId, 'repo::/tmp/s1-wt')
          }
        )
      ).rejects.toThrow(/Provider Bot 首版不支持派发 Worker/)

      // 4. Closes previous High #1 (explicit-worker-terminal-validation.ts:215-217): existing chat in sameBotHome as --terminal MUST be rejected
      await expect(
        assertExplicitWorkerUsable({
          runtime,
          db,
          terminal: {
            address: formatOrcaSessionAddress(provSameHomeChatId),
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: provSameHomeChatId
          },
          from: formatOrcaSessionAddress(provBotHomeSessionId),
          coordinator: {
            address: formatOrcaSessionAddress(provBotHomeSessionId),
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: provBotHomeSessionId
          },
          resolvedWorktreeId: folderWorkspaceKey('fw-h1-prov')
        })
      ).rejects.toThrow(/Provider Bot 首版不支持派发 Worker/)

      // 5. Closes previous High #2 (bot-provider-session-binding.ts:240-245): after restart with DB unavailable & empty structuredWorkerIdentities, caller with unknown workspace/lineage cannot dispatch
      structuredWorkerIdentities.clear()
      activeDb = null
      await expect(
        prepareWorkerStart(
          {
            from: formatOrcaSessionAddress(coldRestartCallerId),
            spec: 'cold restart work',
            worktree: 'current'
          },
          {
            runtime,
            orchestrationCaller: sessionCaller(coldRestartCallerId, 'repo::/tmp/s1-cold')
          }
        )
      ).rejects.toThrow(/Provider Bot 首版不支持派发 Worker/)

      // 6. host_default Bot and ordinary user session continue to pass prepareWorkerStart normally
      activeDb = db
      const hostPrepared = await prepareWorkerStart(
        {
          from: formatOrcaSessionAddress(hostBotSessionId),
          spec: 'host bot work',
          worktree: 'current'
        },
        {
          runtime,
          orchestrationCaller: sessionCaller(hostBotSessionId, folderWorkspaceKey('fw-s1-host'))
        }
      )
      expect(hostPrepared.coordinator?.orcaSessionId).toBe(hostBotSessionId)

      const ordinaryPrepared = await prepareWorkerStart(
        {
          from: formatOrcaSessionAddress(ordinarySessionId),
          spec: 'ordinary user work',
          worktree: 'current'
        },
        {
          runtime,
          orchestrationCaller: sessionCaller(ordinarySessionId, 'repo::/tmp/s1-ordinary')
        }
      )
      expect(ordinaryPrepared.coordinator?.orcaSessionId).toBe(ordinarySessionId)
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  it('prevents a Provider Bot from reusing or taking over a pre-existing host-authenticated chat while preserving host_default chat reuse (S1)', async () => {
    const existingHostChatId = '99999999-1111-4222-8333-444444444444'
    const hostBotChatId = '99999999-1111-4222-8333-555555555555'
    let provBotWithHostChat = makeBot({
      id: 'bot-s1-prov-chat',
      name: 'Provider Chat Bot',
      folderWorkspaceId: 'fw-s1-prov-chat',
      chatSessionId: existingHostChatId,
      execution: { authMode: 'provider', providerId: 'prov-1' }
    })
    const hostBotWithChat = makeBot({
      id: 'bot-s1-host-chat',
      name: 'Host Chat Bot',
      folderWorkspaceId: 'fw-s1-host-chat',
      chatSessionId: hostBotChatId,
      execution: { authMode: 'host_default' }
    })

    const records = new Map<string, Record<string, unknown>>([
      [
        existingHostChatId,
        {
          sessionId: existingHostChatId,
          provider: 'claude',
          location: {
            executionHostId: 'local',
            workspaceId: folderWorkspaceKey('fw-s1-prov-chat')
          },
          accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, '/Users/example/.claude'),
          launchedAccount: {
            fence: 1,
            accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, '/Users/example/.claude')
          },
          providerHandleChain: [],
          lease: { runtimeFence: 1 }
        }
      ],
      [
        hostBotChatId,
        {
          sessionId: hostBotChatId,
          provider: 'claude',
          location: {
            executionHostId: 'local',
            workspaceId: folderWorkspaceKey('fw-s1-host-chat')
          },
          accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, '/Users/example/.claude'),
          launchedAccount: {
            fence: 1,
            accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, '/Users/example/.claude')
          },
          providerHandleChain: [],
          lease: { runtimeFence: 1 }
        }
      ]
    ])

    const createChat = vi.fn(async (bot: Bot, sessionId: string) => {
      records.set(sessionId, {
        sessionId,
        provider: bot.agent,
        location: {
          executionHostId: 'local',
          workspaceId: folderWorkspaceKey(bot.folderWorkspaceId)
        },
        accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, '/Users/example/.claude'),
        providerHandleChain: [],
        lease: { runtimeFence: 1 }
      })
    })
    const closeChat = vi.fn(async () => ({ stopped: true as const }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal BotChatHost stub for botChatSessions ensure/sendToSession tests.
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
      send: vi.fn(async () => ({ kind: 'sent', clientMessageId: 'msg-1' })),
      waitForSendSettlement: vi.fn(async () => ({ kind: 'sent', clientMessageId: 'msg-1' })),
      conversation: vi.fn(() => ({ journal: { items: [] }, queuedMessages: { list: () => [] } })),
      isSessionTabVisible: vi.fn(() => false),
      setSessionTabVisibility: vi.fn(async () => {}),
      setUserConversationName: vi.fn(async () => {})
    } as unknown as BotChatHost

    const chats = botChatSessions({
      bots: {
        list: () => [provBotWithHostChat, hostBotWithChat],
        setHome: async (botId, _of, sessionId) => {
          if (botId === provBotWithHostChat.id) {
            provBotWithHostChat = { ...provBotWithHostChat, chatSessionId: sessionId }
            return provBotWithHostChat
          }
          return hostBotWithChat
        }
      },
      host: async () => host,
      createChat,
      showTab: async () => {},
      closeChat,
      dropUnreadMail: async () => {}
    })

    // Provider Bot must NOT reuse the pre-existing host-authenticated chat; it must replace it with a fresh chat
    const ensuredProv = await chats.ensure(provBotWithHostChat.id, 'owner')
    expect(ensuredProv).not.toBe(existingHostChatId)
    expect(closeChat).toHaveBeenCalledWith(existingHostChatId)
    expect(createChat).toHaveBeenCalledTimes(1)

    // Provider Bot sendToSession must refuse taking over the pre-existing host-authenticated chat
    await expect(
      chats.sendToSession(provBotWithHostChat.id, existingHostChatId, 'hello')
    ).rejects.toThrowError(BotProviderError)

    // host_default Bot continues to reuse its existing chat unchanged
    const ensuredHost = await chats.ensure(hostBotWithChat.id, 'owner')
    expect(ensuredHost).toBe(hostBotChatId)
  })
})
