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
  resolveSessionRewindCheckpointsEnabled,
  subscribeRewindCheckpointsChanged
} from './rewind-checkpoint-settings'
import { RewindCheckpointIndexWarmer } from './rewind-checkpoint-index-warmup'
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

async function createSlowFilterGitRepo(): Promise<{
  repo: string
  holdPath: string
  hashedCount: () => Promise<number>
}> {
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
  const holdPath = path.join(repo, '.git', 'hold')
  await writeFile(holdPath, '', 'utf8')
  const hashedCount = async () =>
    (await readFile(path.join(repo, '.git', 'hashed'), 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean).length
  return { repo, holdPath, hashedCount }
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

  it('does not inherit another host repo override when the session host has no registration for the repo', () => {
    const disabledOverride: { rewindCheckpoints: 'disabled' } = { rewindCheckpoints: 'disabled' }
    const enabledOverride: { rewindCheckpoints: 'enabled' } = { rewindCheckpoints: 'enabled' }
    const globalOnStore = {
      getSettings: () => ({ nativeChatRewindCheckpoints: true }),
      getRepoForHost: (id: string, hostId: string) =>
        id === 'repo-shared' && hostId === 'ssh:host-a' ? disabledOverride : undefined,
      getRepo: (id: string) => (id === 'repo-shared' ? disabledOverride : undefined)
    }
    expect(
      resolveSessionRewindCheckpointsEnabled(
        { executionHostId: 'local', workspaceId: 'repo-shared::/tmp/local' },
        globalOnStore
      )
    ).toEqual({ enabled: true, source: 'global' })
    expect(
      resolveSessionRewindCheckpointsEnabled(
        { executionHostId: 'ssh:host-a', workspaceId: 'ssh:host-a|repo-shared::/srv/a' },
        globalOnStore
      )
    ).toEqual({ enabled: false, source: 'project' })

    const globalOffStore = {
      getSettings: () => ({ nativeChatRewindCheckpoints: false }),
      getRepoForHost: (id: string, hostId: string) =>
        id === 'repo-shared' && hostId === 'ssh:host-a' ? enabledOverride : undefined,
      getRepo: (id: string) => (id === 'repo-shared' ? enabledOverride : undefined)
    }
    expect(
      resolveSessionRewindCheckpointsEnabled(
        { executionHostId: 'ssh:host-b', workspaceId: 'ssh:host-b|repo-shared::/srv/b' },
        globalOffStore
      )
    ).toEqual({ enabled: false, source: 'global' })
    expect(
      resolveSessionRewindCheckpointsEnabled(
        { executionHostId: 'ssh:host-a', workspaceId: 'ssh:host-a|repo-shared::/srv/a' },
        globalOffStore
      )
    ).toEqual({ enabled: true, source: 'project' })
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
    const { repo, holdPath, hashedCount } = await createSlowFilterGitRepo()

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
    cleanups.push(() => service.dispose())
    const warmStartSpy = vi.spyOn(RewindCheckpointIndexWarmer.prototype, 'start')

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
    await rm(holdPath, { force: true })

    await vi.waitFor(() => expect(warmStartSpy).toHaveBeenCalledTimes(1), { timeout: 15_000 })
    await warmStartSpy.mock.results[0]?.value
    expect(await hashedCount()).toBe(1)
    expect(
      await readdir(path.join(repo, '.git', 'orca-checkpoint-indexes')).catch(() => [])
    ).toEqual([])
  })

  it('cancels an active index warmup pass immediately when checkpoints are disabled globally without another send', async () => {
    const { repo, holdPath, hashedCount } = await createSlowFilterGitRepo()
    const stateDir = await mkdtemp(path.join(tmpdir(), 'orca-rewind-cancel-global-'))
    cleanups.push(() => rm(stateDir, { recursive: true, force: true }))
    const store = createSqliteTestStore(Store, { dataFile: path.join(stateDir, 'state.json') })
    store.addRepo({
      id: 'repo-global',
      path: repo,
      displayName: 'Global Cancel Repo',
      badgeColor: '#000000',
      addedAt: 1
    })
    const record: AgentSessionRecord = {
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'sess-global' })),
      launchDirectory: repo,
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: `repo-global::${repo}`,
        workspaceKind: 'git-worktree'
      }
    }
    const journalDatabase = createMemoryJournalDatabase()
    const checkpoints = createStructuredAgentSessionRewindCheckpoints(() => ({
      deps: {
        journalDatabase,
        logger: silentLogger,
        store: {
          getRecord: (id: string) => (id === 'sess-global' ? record : null),
          getConversation: () => null,
          replacedRuntime: () => undefined
        },
        agents: {
          registration: () => ({ definition: { capabilities: { rewind: true } } })
        },
        checkpointFolder: (_location, folder) => folder,
        isRewindCheckpointsEnabled: (location) =>
          resolveSessionRewindCheckpointsEnabled(location, store).enabled,
        subscribeRewindCheckpointsChanged: (listener) =>
          subscribeRewindCheckpointsChanged(store, listener)
      },
      sessions: new Map(),
      runtimeState: { hasDeliveryWork: () => false },
      clientDelivery: { childWorkOpen: () => false },
      now: () => 1_700_000_000_000
    }))
    cleanups.push(() => checkpoints.dispose())

    const warmStartSpy = vi.spyOn(RewindCheckpointIndexWarmer.prototype, 'start')
    const captureAbort = new AbortController()
    const capturing = checkpoints.captureTurnBaseline('sess-global', 'm1', captureAbort.signal)
    await vi.waitFor(async () => expect(await hashedCount()).toBeGreaterThan(0), {
      timeout: 15_000
    })
    captureAbort.abort(new GitCommandTimeoutError(5_000))
    await capturing
    await vi.waitFor(async () => expect(await hashedCount()).toBeGreaterThan(1), {
      timeout: 15_000
    })
    expect(warmStartSpy).toHaveBeenCalledTimes(1)

    // Disable globally without sending another turn; the active warmup must abort while hold still exists.
    store.updateSettings({ nativeChatRewindCheckpoints: false })
    await warmStartSpy.mock.results[0]?.value

    expect(await readFile(holdPath, 'utf8')).toBe('')
    expect(
      await readdir(path.join(repo, '.git', 'orca-checkpoint-indexes')).catch(() => [])
    ).toEqual([])
  })

  it('cancels only affected project warmup passes on project override change and unsubscribes on dispose', async () => {
    const slowA = await createSlowFilterGitRepo()
    const slowC = await createSlowFilterGitRepo()
    const otherRepoDir = await createGitRepo()
    const stateDir = await mkdtemp(path.join(tmpdir(), 'orca-rewind-cancel-project-'))
    cleanups.push(() => rm(stateDir, { recursive: true, force: true }))
    const store = createSqliteTestStore(Store, { dataFile: path.join(stateDir, 'state.json') })
    store.addRepo({
      id: 'repo-a',
      path: slowA.repo,
      displayName: 'Repo A',
      badgeColor: '#000000',
      addedAt: 1
    })
    store.addRepo({
      id: 'repo-b',
      path: otherRepoDir,
      displayName: 'Repo B',
      badgeColor: '#000000',
      addedAt: 2
    })
    store.addRepo({
      id: 'repo-c',
      path: slowC.repo,
      displayName: 'Repo C',
      badgeColor: '#000000',
      addedAt: 3
    })
    const repoA = store.getRepo('repo-a')
    const repoB = store.getRepo('repo-b')
    const repoC = store.getRepo('repo-c')
    expect(repoA && repoB && repoC).toBeTruthy()
    if (!repoA || !repoB || !repoC) {
      return
    }

    const records = new Map<string, AgentSessionRecord>([
      [
        'sess-a',
        {
          ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'sess-a' })),
          launchDirectory: slowA.repo,
          location: {
            executionHostId: 'local',
            wslDistro: null,
            workspaceId: `repo-a::${slowA.repo}`,
            workspaceKind: 'git-worktree'
          }
        }
      ],
      [
        'sess-c',
        {
          ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'sess-c' })),
          launchDirectory: slowC.repo,
          location: {
            executionHostId: 'local',
            wslDistro: null,
            workspaceId: `repo-c::${slowC.repo}`,
            workspaceKind: 'git-worktree'
          }
        }
      ]
    ])
    const journalDatabase = createMemoryJournalDatabase()
    const unsubscribeSpy = vi.fn()
    const checkpoints = createStructuredAgentSessionRewindCheckpoints(() => ({
      deps: {
        journalDatabase,
        logger: silentLogger,
        store: {
          getRecord: (id: string) => records.get(id) ?? null,
          getConversation: () => null,
          replacedRuntime: () => undefined
        },
        agents: {
          registration: () => ({ definition: { capabilities: { rewind: true } } })
        },
        checkpointFolder: (_location, folder) => folder,
        isRewindCheckpointsEnabled: (location) =>
          resolveSessionRewindCheckpointsEnabled(location, store).enabled,
        subscribeRewindCheckpointsChanged: (listener) => {
          const stop = subscribeRewindCheckpointsChanged(store, listener)
          return () => {
            unsubscribeSpy()
            stop()
          }
        }
      },
      sessions: new Map(),
      runtimeState: { hasDeliveryWork: () => false },
      clientDelivery: { childWorkOpen: () => false },
      now: () => 1_700_000_000_000
    }))
    cleanups.push(() => checkpoints.dispose())

    const warmStartSpy = vi.spyOn(RewindCheckpointIndexWarmer.prototype, 'start')

    // Part 1: unrelated project disable + global disable while repo-a is explicitly enabled leave repo-a running.
    const abortA = new AbortController()
    const capturingA = checkpoints.captureTurnBaseline('sess-a', 'm1', abortA.signal)
    await vi.waitFor(async () => expect(await slowA.hashedCount()).toBeGreaterThan(0), {
      timeout: 15_000
    })
    abortA.abort(new GitCommandTimeoutError(5_000))
    await capturingA
    await vi.waitFor(async () => expect(await slowA.hashedCount()).toBeGreaterThan(1), {
      timeout: 15_000
    })
    expect(warmStartSpy).toHaveBeenCalledTimes(1)

    let passASettled = false
    const passAPromise = Promise.resolve(warmStartSpy.mock.results[0]?.value).then(() => {
      passASettled = true
    })
    store.updateRepo(repoB, { rewindCheckpoints: 'disabled' })
    store.updateRepo(repoA, { rewindCheckpoints: 'enabled' })
    store.updateSettings({ nativeChatRewindCheckpoints: false })
    expect(passASettled).toBe(false)

    await rm(slowA.holdPath, { force: true })
    await passAPromise
    expect(
      await readdir(path.join(slowA.repo, '.git', 'orca-checkpoint-indexes')).catch(() => [])
    ).toHaveLength(1)

    // Part 2: disabling repo-c via project override cancels its active warmup immediately without another send.
    store.updateSettings({ nativeChatRewindCheckpoints: true })
    const abortC = new AbortController()
    const capturingC = checkpoints.captureTurnBaseline('sess-c', 'm1', abortC.signal)
    await vi.waitFor(async () => expect(await slowC.hashedCount()).toBeGreaterThan(0), {
      timeout: 15_000
    })
    abortC.abort(new GitCommandTimeoutError(5_000))
    await capturingC
    await vi.waitFor(async () => expect(await slowC.hashedCount()).toBeGreaterThan(1), {
      timeout: 15_000
    })
    expect(warmStartSpy).toHaveBeenCalledTimes(2)

    store.updateRepo(repoC, { rewindCheckpoints: 'disabled' })
    await warmStartSpy.mock.results[1]?.value

    expect(await readFile(slowC.holdPath, 'utf8')).toBe('')
    expect(
      await readdir(path.join(slowC.repo, '.git', 'orca-checkpoint-indexes')).catch(() => [])
    ).toEqual([])

    checkpoints.dispose()
    expect(unsubscribeSpy).toHaveBeenCalledTimes(1)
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
