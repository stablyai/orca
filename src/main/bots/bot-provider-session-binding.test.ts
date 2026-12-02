import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { BotProviderError } from '../../shared/bots/bot-provider-errors'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { createRuntimeBotProviderSessionResolver } from '../runtime/agent-session/installation/runtime-structured-agent-session-bootstrap'
import { assertExplicitWorkerUsable } from '../runtime/rpc/methods/orchestration/worker/start/placement/explicit-worker-terminal-validation'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { createClaudeStructuredLaunchResolver } from '../runtime/agent-session/launch/structured-agent-launch-composition.test-support'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { CLAUDE_STRUCTURED_AGENT } from '../claude/structured/claude-structured-agent-definition'
import { BotProviderCredentialStore } from './bot-provider-credentials'
import { BotProviderStore } from './bot-provider-store'
import {
  createBotProviderSessionResolver,
  createOrchestrationWorkerLineageLookup
} from './bot-provider-session-binding'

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

  it('walks real dispatch_contexts chains (direct, nested, follow-up, retry) to inherit Bot provider', async () => {
    const t1 = db.createTask({ runId: 'run_legacy_local', spec: 'root' })
    const t2 = db.createTask({ runId: 'run_legacy_local', spec: 'child' })
    const t3 = db.createTask({ runId: 'run_legacy_local', spec: 'followup' })
    const t4 = db.createTask({ runId: 'run_legacy_local', spec: 'retry' })

    insertDispatchRow(db, {
      id: 'ctx-root',
      taskId: t1.id,
      assigneeSessionId: 'sess-worker-1',
      creatorSessionId: 'sess-bot-home',
      worktreeId: 'repo::/tmp/wt-worker'
    })
    insertDispatchRow(db, {
      id: 'ctx-child',
      taskId: t2.id,
      assigneeSessionId: 'sess-worker-2',
      creatorSessionId: 'sess-worker-1',
      creatorDispatchId: 'ctx-root'
    })
    insertDispatchRow(db, {
      id: 'ctx-followup',
      taskId: t3.id,
      assigneeSessionId: 'sess-worker-3',
      creatorSessionId: 'sess-worker-2',
      followUpOfDispatchId: 'ctx-child'
    })
    insertDispatchRow(db, {
      id: 'ctx-retry',
      taskId: t4.id,
      assigneeSessionId: 'sess-worker-4',
      creatorSessionId: 'sess-worker-3',
      retryOfDispatchId: 'ctx-followup'
    })

    const workspaces = new Map<string, string>([
      ['sess-bot-home', folderWorkspaceKey('fw-h1-prov')],
      ['sess-worker-1', 'repo::/tmp/wt-worker'],
      ['sess-worker-2', 'repo::/tmp/wt-worker-2'],
      ['sess-worker-3', 'repo::/tmp/wt-worker-3'],
      ['sess-worker-4', 'repo::/tmp/wt-worker-4']
    ])

    const resolver = createBotProviderSessionResolver({
      getBots: () => [providerBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'profiles'),
      workerLineage: createOrchestrationWorkerLineageLookup({
        getOrchestrationDb: () => db,
        getSessionWorkspaceId: (id) => workspaces.get(id) ?? null
      })
    })

    for (const workerSessionId of [
      'sess-worker-1',
      'sess-worker-2',
      'sess-worker-3',
      'sess-worker-4'
    ]) {
      const plan = await resolver({
        sessionId: workerSessionId,
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: workspaces.get(workerSessionId)! }
      })
      expect(plan).not.toBeNull()
      expect(plan!.context.inheritedFromBotId).toBe('bot-h1-prov')
      expect(plan!.envToInject.ANTHROPIC_API_KEY).toBe(fakeKey)
    }
  })

  it('never leaks Bot provider key to an ordinary session sharing the same worktree_id (H1b)', async () => {
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'bot worker in shared wt' })
    insertDispatchRow(db, {
      id: 'ctx-bot-wt',
      taskId: task.id,
      assigneeSessionId: 'sess-bot-worker',
      creatorSessionId: 'sess-bot-home',
      worktreeId: 'repo::/tmp/shared-worktree'
    })

    const resolver = createBotProviderSessionResolver({
      getBots: () => [providerBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'profiles'),
      workerLineage: createOrchestrationWorkerLineageLookup({
        getOrchestrationDb: () => db,
        getSessionWorkspaceId: (id) =>
          id === 'sess-bot-home' ? folderWorkspaceKey('fw-h1-prov') : null
      })
    })

    // Ordinary user session opened in the exact same worktree must NOT inherit the Bot's provider key!
    const ordinaryPlan = await resolver({
      sessionId: 'sess-ordinary-user',
      provider: 'claude',
      location: { executionHostId: 'local', workspaceId: 'repo::/tmp/shared-worktree' }
    })
    expect(ordinaryPlan).toBeNull()
  })

  it('fails closed when OrchestrationDb is null, SQL throws, parent dispatch is missing, or creator session was deleted (H1a)', async () => {
    // 1. OrchestrationDb is null while a provider Bot exists (and DB absence is not proven)
    const nullDbResolver = createBotProviderSessionResolver({
      getBots: () => [providerBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'profiles'),
      workerLineage: createOrchestrationWorkerLineageLookup({
        getOrchestrationDb: () => null,
        getSessionWorkspaceId: () => null
      })
    })
    await expect(
      nullDbResolver({
        sessionId: 'sess-maybe-worker',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: 'repo::/tmp/wt-1' }
      })
    ).rejects.toThrowError(BotProviderError)

    // 2. Creator session deleted for a known worker dispatch -> must fail closed, never return null
    const tDeleted = db.createTask({ runId: 'run_legacy_local', spec: 'deleted creator' })
    insertDispatchRow(db, {
      id: 'ctx-deleted-creator',
      taskId: tDeleted.id,
      assigneeSessionId: 'sess-worker-orphan',
      creatorSessionId: 'sess-deleted-bot-chat'
    })
    // 3. Broken parent dispatch chain -> must fail closed
    const tBroken = db.createTask({ runId: 'run_legacy_local', spec: 'broken parent' })
    insertDispatchRow(db, {
      id: 'ctx-broken-parent',
      taskId: tBroken.id,
      assigneeSessionId: 'sess-worker-broken',
      creatorSessionId: 'sess-intermediate',
      creatorDispatchId: 'ctx-nonexistent-parent'
    })
    // 4. Worker spawned by a normal (non-Bot) user session -> still returns null cleanly
    const tNormal = db.createTask({ runId: 'run_legacy_local', spec: 'normal user worker' })
    insertDispatchRow(db, {
      id: 'ctx-normal-user',
      taskId: tNormal.id,
      assigneeSessionId: 'sess-normal-worker',
      creatorSessionId: 'sess-normal-coordinator'
    })

    const resolver = createBotProviderSessionResolver({
      getBots: () => [providerBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'profiles'),
      workerLineage: createOrchestrationWorkerLineageLookup({
        getOrchestrationDb: () => db,
        getSessionWorkspaceId: (id) =>
          id === 'sess-normal-coordinator' ? 'repo::/tmp/normal-user-repo' : null
      })
    })

    await expect(
      resolver({
        sessionId: 'sess-worker-orphan',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: 'repo::/tmp/wt-orphan' }
      })
    ).rejects.toThrowError(BotProviderError)

    await expect(
      resolver({
        sessionId: 'sess-worker-broken',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: 'repo::/tmp/wt-broken' }
      })
    ).rejects.toThrowError(BotProviderError)

    // Normal user worker still works normally (returns null)
    expect(
      await resolver({
        sessionId: 'sess-normal-worker',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: 'repo::/tmp/wt-normal' }
      })
    ).toBeNull()

    // 5. SQL error (closed DB) -> must fail closed, never swallow and return null
    db.close()
    await expect(
      resolver({
        sessionId: 'sess-worker-after-sql-error',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: 'repo::/tmp/wt-sql' }
      })
    ).rejects.toThrowError(BotProviderError)
  })

  it('keeps ordinary sessions working when no provider Bot exists or no orchestration DB file exists yet', async () => {
    const noProviderResolver = createBotProviderSessionResolver({
      getBots: () => [makeBot({ id: 'bot-legacy', folderWorkspaceId: 'fw-legacy' })],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'profiles'),
      workerLineage: createOrchestrationWorkerLineageLookup({
        getOrchestrationDb: () => null,
        getSessionWorkspaceId: () => null
      })
    })
    expect(
      await noProviderResolver({
        sessionId: 'sess-normal',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: 'repo::/tmp/normal' }
      })
    ).toBeNull()

    const noDbFileResolver = createBotProviderSessionResolver({
      getBots: () => [providerBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'profiles'),
      workerLineage: createOrchestrationWorkerLineageLookup({
        getOrchestrationDb: () => null,
        hasOrchestrationDbFile: () => false,
        getSessionWorkspaceId: () => null
      })
    })
    expect(
      await noDbFileResolver({
        sessionId: 'sess-normal-fresh-install',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: 'repo::/tmp/normal' }
      })
    ).toBeNull()
  })

  it('refuses switching a pre-existing host-authenticated ordinary session onto a Bot provider key when targeted by a dispatch (M7)', async () => {
    const botHomeSessionId = '11111111-1111-4111-8111-111111111111'
    if (!isOrcaSessionId(botHomeSessionId)) {
      throw new Error('Expected valid OrcaSessionId')
    }
    const existingHostSessionId = '22222222-2222-4222-8222-222222222222'
    const existingExternalSessionId = '33333333-3333-4333-8333-333333333333'

    const startedHost = db.createStartingWorkerDispatch({
      taskRunId: 'run_legacy_local',
      taskSpec: 'reuse existing host chat with launchedAccount',
      startOptions: {},
      creator: { kind: 'session', orcaSessionId: botHomeSessionId },
      maxDepth: 3
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: startedHost.dispatch.id,
      handle: `orca_session_id:${existingHostSessionId}`,
      paneKey: null,
      processIncarnation: null,
      worktreeId: 'repo::/tmp/ordinary-wt',
      effects: [],
      setupState: 'not_applicable',
      terminalOwnership: 'external'
    })

    const startedExternal = db.createStartingWorkerDispatch({
      taskRunId: 'run_legacy_local',
      taskSpec: 'reuse external chat without launchedAccount field',
      startOptions: {},
      creator: { kind: 'session', orcaSessionId: botHomeSessionId },
      maxDepth: 3
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: startedExternal.dispatch.id,
      handle: `orca_session_id:${existingExternalSessionId}`,
      paneKey: null,
      processIncarnation: null,
      worktreeId: 'repo::/tmp/ordinary-wt-2',
      effects: [],
      setupState: 'not_applicable',
      terminalOwnership: 'external'
    })

    const resolver = createBotProviderSessionResolver({
      getBots: () => [providerBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'profiles'),
      workerLineage: createOrchestrationWorkerLineageLookup({
        getOrchestrationDb: () => db,
        getSessionWorkspaceId: (id) =>
          id === botHomeSessionId ? folderWorkspaceKey('fw-h1-prov') : null
      })
    })

    // Case 1: Pre-existing host-authenticated ordinary session (non-isolated launchedAccount)
    await expect(
      resolver({
        sessionId: existingHostSessionId,
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: 'repo::/tmp/ordinary-wt' },
        launchedAccount: {
          fence: 1,
          accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, '/Users/example/.claude')
        }
      })
    ).rejects.toThrowError(BotProviderError)

    // Case 2: External existing chat (ownership_state='external', never provider-isolated)
    await expect(
      resolver({
        sessionId: existingExternalSessionId,
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: 'repo::/tmp/ordinary-wt-2' }
      })
    ).rejects.toThrowError(BotProviderError)
  })

  it('writes assignee_orca_session_id in prepareStartingWorkerAuthority before worker first launch and delivers provider plan end-to-end (M7)', async () => {
    const botHomeSessionId = '44444444-4444-4444-8444-444444444444'
    if (!isOrcaSessionId(botHomeSessionId)) {
      throw new Error('Expected valid OrcaSessionId')
    }
    const workerSessionId = '55555555-5555-4555-8555-555555555555'
    const workerHandle = mintStructuredWorkerHandle()

    // Exact production sequence in local-worker-start.ts:
    // 1. createStartingWorkerDispatch
    const started = db.createStartingWorkerDispatch({
      taskRunId: 'run_legacy_local',
      taskSpec: 'run provider-backed worker task',
      startOptions: {},
      creator: { kind: 'session', orcaSessionId: botHomeSessionId },
      maxDepth: 3
    })
    // 2. prepareStartingWorkerAuthority (runs in bindTerminal() before sendStructuredWorkerPreamble spawns Claude)
    db.prepareStartingWorkerAuthority({
      dispatchId: started.dispatch.id,
      handle: workerHandle,
      paneKey: mintStructuredWorkerPaneKey(workerSessionId),
      processIncarnation: structuredWorkerProcessIncarnation(workerSessionId),
      worktreeId: 'repo::/tmp/wt-real-worker',
      effects: [],
      setupState: 'not_applicable',
      terminalOwnership: 'created'
    })

    // Verify assignee_orca_session_id is durably written before launch
    expect(db.getDispatchContextById(started.dispatch.id)?.assignee_orca_session_id).toBe(
      workerSessionId
    )

    const resolveBotProviderLaunch = createBotProviderSessionResolver({
      getBots: () => [providerBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'profiles'),
      workerLineage: createOrchestrationWorkerLineageLookup({
        getOrchestrationDb: () => db,
        getSessionWorkspaceId: (id) =>
          id === botHomeSessionId ? folderWorkspaceKey('fw-h1-prov') : null
      })
    })

    // 3. First launch of fresh worker session record (atRest: true -> no prior launchedAccount/handles)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AgentSessionRecord fields consumed by claudeStructuredLaunchPart.
    const workerRecord = {
      schemaVersion: 2,
      sessionId: workerSessionId,
      provider: 'claude',
      providerHandleChain: [],
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'repo::/tmp/wt-real-worker',
        workspaceKind: 'git-worktree'
      },
      accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, join(tempRoot, 'host-claude'))
    } as unknown as AgentSessionRecord

    const launchResolver = createClaudeStructuredLaunchResolver({
      store: {
        getRecord: () => workerRecord,
        pinLaunchDirectory: async () => workerRecord
      },
      resolveWorkspacePath: async () => tempRoot,
      resolveCommand: () => ({ command: '/usr/local/bin/claude', prefixArgs: [] }),
      resolveLaunchArgs: () => [],
      resolveAuthPolicy: () => ({ account: 'system' }),
      resolveInheritedEnv: async () => ({ PATH: '/usr/bin:/bin', HOME: '/Users/example' }),
      resolveBotProviderLaunch
    })

    const launch = await launchResolver({
      identity: {
        sessionId: workerSessionId,
        hostId: 'local',
        agent: 'claude',
        workspaceId: 'repo::/tmp/wt-real-worker',
        providerHandle: null
      },
      spawnToken: null
    })
    expect(launch.env.ANTHROPIC_API_KEY).toBe(fakeKey)
    expect(launch.botProviderBinding?.authMode).toBe('provider')
    expect(launch.options.strictMcpConfig).toBe(true)
  })

  it('keeps unrelated ordinary sessions running when OrchestrationDb is unavailable while failing closed for provider-related and known worker sessions (M8)', async () => {
    const knownWorkerIds = new Set(['sess-known-worker-m8'])

    const unavailableDbResolver = createBotProviderSessionResolver({
      getBots: () => [providerBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'profiles'),
      workerLineage: createOrchestrationWorkerLineageLookup({
        getOrchestrationDb: () => {
          throw new Error('SQLITE_BUSY: orchestration db unavailable')
        },
        getSessionWorkspaceId: () => null,
        isKnownWorkerSession: (id) => knownWorkerIds.has(id)
      })
    })

    // 1. Unrelated ordinary user session starts normally even when OrchestrationDb throws
    expect(
      await unavailableDbResolver({
        sessionId: 'sess-unrelated-ordinary-m8',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: 'repo::/tmp/unrelated-repo' }
      })
    ).toBeNull()

    // 2. Known structured worker session fails closed when OrchestrationDb is unavailable
    await expect(
      unavailableDbResolver({
        sessionId: 'sess-known-worker-m8',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: 'repo::/tmp/worker-wt' }
      })
    ).rejects.toThrowError(BotProviderError)

    // 3. Previously provider-isolated session fails closed when OrchestrationDb is unavailable
    await expect(
      unavailableDbResolver({
        sessionId: 'sess-previously-isolated-m8',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: 'repo::/tmp/worker-wt-2' },
        accountHome: { path: join(tempRoot, 'bot-provider-profiles', 'bot-h1-prov', 'prov-1') }
      })
    ).rejects.toThrowError(BotProviderError)

    // 4. Direct provider Bot home session still resolves normally without needing OrchestrationDb
    const directPlan = await unavailableDbResolver({
      sessionId: 'sess-direct-bot-m8',
      provider: 'claude',
      location: { executionHostId: 'local', workspaceId: folderWorkspaceKey('fw-h1-prov') }
    })
    expect(directPlan?.envToInject.ANTHROPIC_API_KEY).toBe(fakeKey)
  })

  it('uses real structuredWorkerIdentities registry with !== null so unrelated ordinary sessions start when OrchestrationDb is unavailable (N3)', async () => {
    const knownWorkerSessionId = '66666666-6666-4666-8666-666666666666'
    const ordinarySessionId = '77777777-7777-4777-8777-777777777777'
    const knownHandle = mintStructuredWorkerHandle()

    structuredWorkerIdentities.clear()
    try {
      structuredWorkerIdentities.register({
        handle: knownHandle,
        sessionId: knownWorkerSessionId,
        agent: 'claude',
        paneKey: mintStructuredWorkerPaneKey(knownWorkerSessionId),
        processIncarnation: structuredWorkerProcessIncarnation(knownWorkerSessionId),
        worktreeId: 'repo::/tmp/n3-worker-wt',
        hostScope: { kind: 'local', hostId: 'local' }
      })

      const runtimeResolver = createRuntimeBotProviderSessionResolver({
        getBots: () => [providerBot],
        getExistingOrchestrationDb: () => null,
        getSessionWorkspaceId: () => null,
        providerStore: providers,
        credentialStore: credentials,
        isolatedConfigRoot: join(tempRoot, 'profiles')
      })

      // Unrelated ordinary session is NOT in structuredWorkerIdentities -> getBySessionId returns null -> must start normally
      expect(
        await runtimeResolver({
          sessionId: ordinarySessionId,
          provider: 'claude',
          location: { executionHostId: 'local', workspaceId: 'repo::/tmp/ordinary-n3' }
        })
      ).toBeNull()

      // Registered structured worker IS in structuredWorkerIdentities -> must fail closed when DB is unavailable
      await expect(
        runtimeResolver({
          sessionId: knownWorkerSessionId,
          provider: 'claude',
          location: { executionHostId: 'local', workspaceId: 'repo::/tmp/n3-worker-wt' }
        })
      ).rejects.toThrowError(BotProviderError)
    } finally {
      structuredWorkerIdentities.clear()
    }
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
})
