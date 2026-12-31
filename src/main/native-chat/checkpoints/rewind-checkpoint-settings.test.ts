import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { GitCommandTimeoutError } from '#shared/git/commands/git-command-timeout'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '#shared/remote-runtime/cli-agent-caller-capability'
import type { RewindCheckpointsProjectOverride } from '#shared/native-chat/settings/native-chat-rewind-checkpoints'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../agent-session-journal/database/journal-domain-schema'
import { readJournalSqlDatabase } from '../agent-session-journal/chat-reads/journal-sql-database-read'
import { applyJournalWriterEffect } from '../agent-session-journal/journal-writer-effects'
import { Store } from '../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  readPersistedState
} from '../../persistence/persistence-test-harness'
import { hydrateRepo } from '../../persistence/tracking-repos/repo-hydration'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcDispatchStreamingOptions } from '../../runtime/rpc/dispatch/dispatcher-stream-options'
import { REPO_METHODS } from '../../runtime/rpc/methods/projects/repo'
import { createStructuredAgentSessionRewindCheckpoints } from './rewind-checkpoint-host'
import {
  resolveRewindCheckpointRepoId,
  resolveSessionRewindCheckpointsEnabled
} from './rewind-checkpoint-settings'
import { RewindCheckpointService } from './rewind-checkpoint-service'
import { sqliteCheckpointStorage } from './rewind-checkpoint-sqlite-storage.test-fixture'
import type { RewindCheckpointJournalDatabase } from './rewind-checkpoint-storage'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

installRealWorkerThreadChildProcesses()

const execFileAsync = promisify(execFile)
const silentLogger = { info: () => {}, warn: () => {}, error: () => {} }
const cleanups: (() => unknown)[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestStores()
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

async function git(cwd: string, args: string[]): Promise<string> {
  return (await execFileAsync('git', args, { cwd })).stdout.trim()
}

async function createGitRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-rewind-setting-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  await git(dir, ['init', '-b', 'main'])
  await git(dir, ['config', 'user.name', 'Test'])
  await git(dir, ['config', 'user.email', 'test@example.com'])
  await writeFile(path.join(dir, 'tracked.txt'), 'initial\n', 'utf8')
  await git(dir, ['add', '.'])
  await git(dir, ['commit', '-m', 'init'])
  return dir
}

function createMemoryJournalDatabase(): RewindCheckpointJournalDatabase {
  const db = new Database(':memory:')
  cleanups.push(() => db.close())
  migrateJournalDomainSchema(db)
  return {
    readOnly: false,
    isClosed: false,
    readers: {
      database: async (request) => readJournalSqlDatabase(db, request)
    },
    effects: async (effects) => effects.map((effect) => applyJournalWriterEffect(db, '', effect))
  }
}

describe('resolveRewindCheckpointRepoId and resolveSessionRewindCheckpointsEnabled', () => {
  it('extracts repo ids from git worktrees, folder projects, and host-qualified keys while ignoring standalone folders', () => {
    expect(resolveRewindCheckpointRepoId({ workspaceId: 'repo-1::/tmp/wt' })).toBe('repo-1')
    expect(resolveRewindCheckpointRepoId({ workspaceId: 'worktree:repo-2::/tmp/wt' })).toBe(
      'repo-2'
    )
    expect(resolveRewindCheckpointRepoId({ workspaceId: 'ssh:box|repo-3::/srv/wt' })).toBe('repo-3')
    expect(
      resolveRewindCheckpointRepoId({
        workspaceId: 'folder-repo::/tmp/dir::workspace:11111111-2222-3333-4444-555555555555'
      })
    ).toBe('folder-repo')
    expect(resolveRewindCheckpointRepoId({ workspaceId: 'folder:standalone-1' })).toBeNull()
    expect(resolveRewindCheckpointRepoId({ workspaceId: 'floating' })).toBeNull()
    expect(resolveRewindCheckpointRepoId(null)).toBeNull()
  })

  it('resolves global and per-project overrides for worktree and folder-project sessions', () => {
    const enabledOverride: { rewindCheckpoints: 'enabled' } = { rewindCheckpoints: 'enabled' }
    const disabledOverride: { rewindCheckpoints: 'disabled' } = { rewindCheckpoints: 'disabled' }
    const store = {
      getSettings: () => ({ nativeChatRewindCheckpoints: false }),
      getRepoForHost: (id: string) =>
        id === 'repo-on' ? enabledOverride : id === 'repo-off' ? disabledOverride : {}
    }
    expect(
      resolveSessionRewindCheckpointsEnabled(
        { executionHostId: 'local', workspaceId: 'repo-on::/tmp/a' },
        store
      )
    ).toEqual({ enabled: true, source: 'project' })
    expect(
      resolveSessionRewindCheckpointsEnabled(
        { executionHostId: 'local', workspaceId: 'repo-inherit::/tmp/b' },
        store
      )
    ).toEqual({ enabled: false, source: 'global' })
    expect(
      resolveSessionRewindCheckpointsEnabled(
        { executionHostId: 'local', workspaceId: 'folder:standalone' },
        store
      )
    ).toEqual({ enabled: false, source: 'global' })
  })
})

describe('rewind checkpoint host gating', () => {
  it('skips baseline capture and git spawns when checkpoints are disabled, and reports unavailable without blocking conversation rewind', async () => {
    const repo = await createGitRepo()
    await writeFile(path.join(repo, 'untracked.txt'), 'new file\n', 'utf8')
    const journalDatabase = createMemoryJournalDatabase()
    const serviceCaptureSpy = vi.spyOn(RewindCheckpointService.prototype, 'captureTurnBaseline')

    let enabled = false
    const record: AgentSessionRecord = {
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'sess-1' })),
      launchDirectory: repo,
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: `repo-1::${repo}`,
        workspaceKind: 'git-worktree'
      }
    }

    const checkpoints = createStructuredAgentSessionRewindCheckpoints(() => ({
      deps: {
        journalDatabase,
        logger: silentLogger,
        store: {
          getRecord: (id: string) => (id === 'sess-1' ? record : null),
          getConversation: () => null,
          replacedRuntime: () => undefined
        },
        agents: {
          registration: () => ({ definition: { capabilities: { rewind: true } } })
        },
        checkpointFolder: (_location, folder) => folder,
        isRewindCheckpointsEnabled: () => enabled
      },
      sessions: new Map(),
      runtimeState: { hasDeliveryWork: () => false },
      clientDelivery: { childWorkOpen: () => false },
      now: () => 1_700_000_000_000
    }))

    await checkpoints.captureTurnBaseline('sess-1', 'msg-disabled')

    expect(serviceCaptureSpy).not.toHaveBeenCalled()
    expect(await git(repo, ['for-each-ref', 'refs/orca/checkpoints'])).toBe('')
    expect(
      await readdir(path.join(repo, '.git', 'orca-checkpoint-indexes')).catch(() => [])
    ).toEqual([])
    expect(
      await checkpoints.checkRewindCheckpoint('sess-1', agentJournalSubmissionKey('msg-disabled'))
    ).toEqual({
      canRestoreFiles: false,
      reason: 'no-checkpoint',
      checkpointsDisabled: true
    })
    expect(
      await checkpoints.preflightRestoreForRewind(
        'sess-1',
        agentJournalSubmissionKey('msg-disabled')
      )
    ).toBe('checkpoint-unavailable')

    // Re-enabling (e.g. per-project override or toggling global back on) captures normally.
    enabled = true
    await checkpoints.captureTurnBaseline('sess-1', 'msg-enabled')

    expect(serviceCaptureSpy).toHaveBeenCalledTimes(1)
    expect(await git(repo, ['for-each-ref', 'refs/orca/checkpoints'])).not.toBe('')
    expect(
      await checkpoints.checkRewindCheckpoint('sess-1', agentJournalSubmissionKey('msg-enabled'))
    ).toEqual({ canRestoreFiles: true })

    // Disabling again keeps earlier snapshots restorable while skipping future turns.
    enabled = false
    await checkpoints.captureTurnBaseline('sess-1', 'msg-disabled-2')

    expect(serviceCaptureSpy).toHaveBeenCalledTimes(1)
    expect(
      await checkpoints.checkRewindCheckpoint('sess-1', agentJournalSubmissionKey('msg-enabled'))
    ).toEqual({ canRestoreFiles: true })
    expect(
      await checkpoints.checkRewindCheckpoint('sess-1', agentJournalSubmissionKey('msg-disabled-2'))
    ).toEqual({
      canRestoreFiles: false,
      reason: 'no-checkpoint',
      checkpointsDisabled: true
    })
  })

  it('skips background index warming when checkpoints are disabled before a slow capture times out', async () => {
    const repo = await createGitRepo()
    await git(repo, [
      'config',
      'filter.slow.clean',
      'echo %f >> .git/hashed; while [ -e .git/hold ]; do sleep 0.05; done; cat'
    ])
    await writeFile(path.join(repo, '.gitattributes'), '*.slow filter=slow\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'add filter'])
    await writeFile(path.join(repo, 'big.slow'), 'large\n', 'utf8')
    await utimes(path.join(repo, 'big.slow'), 1_700_000_000, 1_700_000_000)
    await writeFile(path.join(repo, '.git', 'hold'), '', 'utf8')

    const opened = sqliteCheckpointStorage()
    cleanups.push(() => opened.db.close())
    let expireBudget = () => {}
    let warmAllowed = true
    const service = new RewindCheckpointService(
      opened.storage,
      silentLogger,
      () => 1_700_000_000_000,
      () => {
        const budget = new AbortController()
        expireBudget = () => budget.abort(new GitCommandTimeoutError(5_000))
        return { signal: budget.signal, timedOut: () => budget.signal.aborted, cleanup: () => {} }
      },
      () => warmAllowed
    )
    const hashedCount = async () =>
      (await readFile(path.join(repo, '.git', 'hashed'), 'utf8').catch(() => ''))
        .split('\n')
        .filter(Boolean).length

    const capturing = service.captureTurnBaseline({
      sessionId: 'sess-timeout',
      itemId: 'orca:send:m1',
      cwd: repo,
      wslDistro: null
    })
    await vi.waitFor(async () => expect(await hashedCount()).toBeGreaterThan(0), {
      timeout: 15_000
    })

    // User turns checkpoints off while the capture is in flight, then the capture times out.
    warmAllowed = false
    expireBudget()
    await capturing
    await rm(path.join(repo, '.git', 'hold'), { force: true })
    await service.stopIndexPasses(['sess-timeout'])

    expect(await hashedCount()).toBe(1)
    expect(
      await readdir(path.join(repo, '.git', 'orca-checkpoint-indexes')).catch(() => [])
    ).toEqual([])
  })
})

describe('persistence, hydration, and paired-host authorization for rewindCheckpoints', () => {
  it('persists global and per-project overrides across reloads and drops malformed values on hydration', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'orca-rewind-persist-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const repoDir = await createGitRepo()
    const dataFile = path.join(dir, 'state.json')
    const store = createSqliteTestStore(Store, { dataFile })

    store.updateSettings({ nativeChatRewindCheckpoints: false })
    store.addRepo({
      id: 'repo-persist',
      path: repoDir,
      displayName: 'Persist Repo',
      badgeColor: '#000000',
      addedAt: 1
    })
    const added = store.getRepo('repo-persist')
    expect(added).toBeDefined()
    if (!added) {
      return
    }
    expect(added.rewindCheckpoints).toBeUndefined()

    const updated = store.updateRepo(added, { rewindCheckpoints: 'enabled' })
    expect(updated?.rewindCheckpoints).toBe('enabled')
    store.flushOrThrow()

    const persisted = readPersistedState(dataFile)
    expect(persisted.settings.nativeChatRewindCheckpoints).toBe(false)
    expect(persisted.repos.find((r) => r.id === 'repo-persist')?.rewindCheckpoints).toBe('enabled')

    const cleared = store.updateRepo(added, { rewindCheckpoints: 'inherit' })
    expect(cleared?.rewindCheckpoints).toBeUndefined()
    store.flushOrThrow()
    expect(
      readPersistedState(dataFile).repos.find((r) => r.id === 'repo-persist')?.rewindCheckpoints
    ).toBeUndefined()

    const malformed = { ...added }
    Reflect.set(malformed, 'rewindCheckpoints', 'bogus')
    expect(hydrateRepo(malformed, new Map()).rewindCheckpoints).toBeUndefined()
  })

  it('refuses agent, CLI, and plugin mutations of repo.rewindCheckpoints while allowing paired desktop person writes', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'orca-rewind-rpc-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const repoDir = await createGitRepo()
    const store = createSqliteTestStore(Store, { dataFile: path.join(dir, 'state.json') })
    store.addRepo({
      id: 'repo-rpc',
      path: repoDir,
      displayName: 'RPC Repo',
      badgeColor: '#000000',
      addedAt: 1
    })
    const added = store.getRepo('repo-rpc')
    expect(added).toBeDefined()
    if (!added) {
      return
    }
    const runtime = new OrcaRuntimeService(store)
    const dispatcher = new RpcDispatcher({ runtime, methods: REPO_METHODS })
    const paired: NonNullable<RpcDispatchStreamingOptions['callerScope']> = {
      kind: 'runtime-paired',
      grants: []
    }
    const person = [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]

    const sendUpdate = (
      options: RpcDispatchStreamingOptions,
      rewindCheckpoints: RewindCheckpointsProjectOverride | null
    ) =>
      dispatcher.dispatch(
        {
          id: 'repo-update',
          authToken: 'test',
          method: 'repo.update',
          params: { repo: added.id, updates: { rewindCheckpoints } }
        },
        options
      )

    const blocked: Record<string, RpcDispatchStreamingOptions> = {
      cli: {},
      agent: {
        callerScope: paired,
        pairedDeviceId: 'desktop-1',
        clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
      },
      plugin: {
        callerScope: paired,
        pairedDeviceId: 'desktop-1',
        clientCapabilities: person,
        plugin: { key: 'test-plugin', name: 'Test Plugin' }
      },
      browser: {
        callerScope: { ...paired, browser: true },
        pairedDeviceId: 'browser-1',
        clientCapabilities: person
      },
      phone: {
        callerScope: { kind: 'mobile' },
        pairedDeviceId: 'phone-1',
        clientKind: 'mobile'
      }
    }
    for (const [who, options] of Object.entries(blocked)) {
      await expect(sendUpdate(options, 'disabled'), who).resolves.toMatchObject({
        ok: false,
        error: { code: 'invalid_argument' }
      })
    }
    expect(store.getRepo(added.id)?.rewindCheckpoints).toBeUndefined()

    const desktopPerson: RpcDispatchStreamingOptions = {
      callerScope: paired,
      pairedDeviceId: 'desktop-1',
      clientCapabilities: person
    }
    await expect(sendUpdate(desktopPerson, 'disabled')).resolves.toMatchObject({
      ok: true,
      result: { repo: { rewindCheckpoints: 'disabled' } }
    })
    expect(store.getRepo(added.id)?.rewindCheckpoints).toBe('disabled')

    await expect(sendUpdate(desktopPerson, 'inherit')).resolves.toMatchObject({
      ok: true
    })
    expect(store.getRepo(added.id)?.rewindCheckpoints).toBeUndefined()
  })
})
