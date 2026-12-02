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
})
