import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { composeWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import { canonicalWorktreeIdentity } from '../../../shared/worktree/identity'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import {
  getDefaultWorkspaceCleanupRules,
  mergeWorkspaceCleanupRulesInput,
  normalizeRepoWorkspaceCleanupPolicy,
  normalizeWorkspaceCleanupRules,
  withEveryRuleOff
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import {
  evaluateWorkspaceCleanup,
  WORKSPACE_CLEANUP_RULE_GRACE_MS
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { BotItemsStore } from '../../bots/bot-items-store'
import { BotItemsHost, type BotItemsHostDeps } from '../../bots/bot-items-runtime'
import type { BotItemsRemote } from '../../bots/bot-items-ops'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { WorkspaceLifecycleQueue } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import { workspaceLifecycleKey } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'
import { collectWorkspaceCleanupWorkspaces } from './workspace-cleanup-run-evidence'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'
import { readWorkspaceCleanupRunHistory } from './workspace-cleanup-run-history'
import { peekWorktreeMetaForHost } from '../../persistence/loading-store/worktree-metadata/worktree-identity-metadata'

const NOW = 1_800_000_000_000
const OLD_ACTIVITY = NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
const tempDirs: string[] = []
const openDbs: { close: () => void }[] = []

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function testGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com'
  }
  delete env.GIT_DIR
  delete env.GIT_WORK_TREE
  delete env.GIT_INDEX_FILE
  delete env.GIT_COMMON_DIR
  delete env.GIT_OBJECT_DIRECTORY
  delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES
  return env
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: testGitEnv()
  }).trim()
}

function createRealGitRepoAndWorktree(options?: {
  branch?: string
  commitFeature?: boolean
  pushToRemote?: boolean
}): { repo: Repo; worktreePath: string; worktreeId: string } {
  const root = makeTempDir('orca-bot-cleanup-')
  const remotePath = join(root, 'remote.git')
  const repoPath = join(root, 'repo')
  const worktreePath = join(root, 'wt-bot')
  const branch = options?.branch ?? 'bot/task-1'
  const env = testGitEnv()
  execFileSync('git', ['init', '--bare', remotePath], { encoding: 'utf8', env })
  execFileSync('git', ['init', '-b', 'main', repoPath], { encoding: 'utf8', env })
  writeFileSync(join(repoPath, 'README.md'), 'init\n')
  git(repoPath, ['add', 'README.md'])
  git(repoPath, ['commit', '-m', 'init'])
  git(repoPath, ['remote', 'add', 'origin', remotePath])
  git(repoPath, ['push', '-u', 'origin', 'main'])
  git(repoPath, ['worktree', 'add', '-b', branch, worktreePath, 'main'])
  if (options?.commitFeature) {
    writeFileSync(join(worktreePath, 'feature.txt'), 'bot change\n')
    git(worktreePath, ['add', 'feature.txt'])
    git(worktreePath, ['commit', '-m', 'bot work'])
  }
  if (options?.pushToRemote) {
    git(worktreePath, ['push', '-u', 'origin', branch])
  }
  const repo: Repo = {
    id: 'repo-1',
    path: repoPath,
    displayName: 'app',
    badgeColor: '#000',
    addedAt: 0
  }
  return { repo, worktreePath, worktreeId: `${repo.id}::${worktreePath}` }
}

function makeSummary(args: {
  worktreeId: string
  repoId: string
  path: string
  branch: string
}): RuntimeWorktreePsSummary {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
  return {
    workspaceKind: 'git',
    worktreeId: args.worktreeId,
    repoId: args.repoId,
    path: args.path,
    displayName: 'bot-wt',
    branch: args.branch,
    isMainWorktree: false,
    isPinned: false,
    isActive: false,
    isArchived: false,
    createdAt: OLD_ACTIVITY - 60_000,
    lastActivityAt: OLD_ACTIVITY,
    unverifiableTerminalCount: 0,
    agents: []
  } as unknown as RuntimeWorktreePsSummary
}

function makePR(overrides: Partial<PRInfo> = {}): PRInfo {
  return {
    number: 42,
    title: 'Bot PR',
    state: 'merged',
    url: 'https://github.com/org/repo/pull/42',
    checksStatus: 'success',
    updatedAt: '',
    mergeable: 'UNKNOWN',
    ...overrides
  }
}

function seedSettledBotWorker(db: OrchestrationDb, dispatchId: string, worktreeId: string): void {
  db.db.prepare(`INSERT OR IGNORE INTO runs (id, objective) VALUES ('run-1', 'bot work')`).run()
  db.db
    .prepare(
      `INSERT INTO dispatch_contexts (id, run_id, task_id, assignee_handle, status, origin_ref)
       VALUES (?, 'run-1', ?, ?, 'completed', 'bot-item:item-1')`
    )
    .run(dispatchId, `task-${dispatchId}`, `worker:${dispatchId}`)
  db.db
    .prepare(
      `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, agent_terminal_handle, effects)
       VALUES (?, 'succeeded', ?, ?, ?)`
    )
    .run(
      dispatchId,
      worktreeId,
      `worker:${dispatchId}`,
      JSON.stringify([{ kind: 'worktree', id: worktreeId, action: 'created_child' }])
    )
  const createdAt = new Date(OLD_ACTIVITY - 30_000).toISOString().replace('T', ' ').slice(0, 19)
  db.db
    .prepare(
      `INSERT INTO worker_terminal_resources (
         id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle,
         ownership_state, release_state, created_at
       ) VALUES (?, ?, ?, ?, ?, 'released', 'released', ?)`
    )
    .run(`res-${dispatchId}`, dispatchId, dispatchId, worktreeId, `worker:${dispatchId}`, createdAt)
}

function metadataWithRemoteLegacyOwner(repo: Repo, worktreeId: string) {
  const state = getDefaultPersistedState(repo.path)
  const remote: WorktreeMeta = {
    hostId: 'ssh:other-host',
    instanceId: 'remote-instance',
    displayName: 'Remote worktree',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: OLD_ACTIVITY
  }
  const local: WorktreeMeta = {
    ...remote,
    hostId: LOCAL_EXECUTION_HOST_ID,
    instanceId: 'local-instance',
    displayName: 'Local automation worktree',
    automationProvenance: {
      kind: 'created-by-automation',
      automationId: 'local-automation',
      automationRunId: 'local-run',
      automationNameSnapshot: 'Local automation',
      automationRunTitleSnapshot: 'Local per-run worktree',
      executionTargetType: 'local',
      executionTargetId: LOCAL_EXECUTION_HOST_ID,
      projectId: repo.id,
      repoId: repo.id,
      createdAt: OLD_ACTIVITY
    }
  }
  const localKey = canonicalWorktreeIdentity({
    worktreeId,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    instanceId: local.instanceId!
  })
  state.worktreeMeta[worktreeId] = remote
  state.worktreeMetaByIdentity = { [localKey]: local }
  state.worktreeIdentityAliases = {
    [composeWorktreeHostIdentity(LOCAL_EXECUTION_HOST_ID, worktreeId)]: [localKey]
  }
  return state
}

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()!.close()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('bot worktree auto-cleanup policy defaults and opt-out preservation', () => {
  it('enables botWorkspaces by default while keeping all human/general cleanup rules OFF', () => {
    const defaults = getDefaultWorkspaceCleanupRules()
    expect(defaults.botWorkspaces.enabled).toBe(true)
    expect(defaults.merged.enabled).toBe(false)
    expect(defaults.unchanged.enabled).toBe(false)
    expect(defaults.inactive.enabled).toBe(false)
    expect(defaults.automationRuns.enabled).toBe(false)
    expect(defaults.orchestrationWorkers.enabled).toBe(false)
    expect(defaults.keepWhen).toBe('any-local-files')
  })

  it('preserves explicit botWorkspaces opt-out across normalization and 5-rule paired-client writes', () => {
    const optedOut = normalizeWorkspaceCleanupRules({ botWorkspaces: { enabled: false } })
    expect(optedOut.botWorkspaces.enabled).toBe(false)

    const legacyWrite = {
      merged: { enabled: true },
      unchanged: { enabled: false, afterDays: 1 },
      inactive: { enabled: false, afterDays: 30, action: 'archive' as const },
      automationRuns: { enabled: false },
      orchestrationWorkers: { enabled: false },
      keepWhen: 'any-local-files' as const
    }
    const mergedGlobal = mergeWorkspaceCleanupRulesInput(optedOut, legacyWrite)
    expect(mergedGlobal.botWorkspaces.enabled).toBe(false)
    expect(mergedGlobal.merged.enabled).toBe(true)

    const mergedRepo = normalizeRepoWorkspaceCleanupPolicy(
      { mode: 'custom', rules: legacyWrite },
      { mode: 'custom', rules: optedOut }
    )
    expect(mergedRepo).toEqual({
      mode: 'custom',
      rules: { ...legacyWrite, botWorkspaces: { enabled: false } }
    })

    // Older 5-rule client switching from inherited global opt-out or from 'off' must NOT silently re-enable botWorkspaces.
    const fromGlobalOptOut = normalizeRepoWorkspaceCleanupPolicy(
      { mode: 'custom', rules: legacyWrite },
      undefined,
      optedOut
    )
    expect(fromGlobalOptOut).toEqual({
      mode: 'custom',
      rules: { ...legacyWrite, botWorkspaces: { enabled: false } }
    })
    const fromOff = normalizeRepoWorkspaceCleanupPolicy(
      { mode: 'custom', rules: legacyWrite },
      { mode: 'off' },
      getDefaultWorkspaceCleanupRules()
    )
    expect(fromOff).toEqual({
      mode: 'custom',
      rules: { ...legacyWrite, botWorkspaces: { enabled: false } }
    })
  })

  it('enforces lossless ignored-file protection for botWorkspaces even when keepWhen is uncommitted', () => {
    const rules = { ...getDefaultWorkspaceCleanupRules(), keepWhen: 'uncommitted' as const }
    expect(
      evaluateWorkspaceCleanup(
        {
          reasons: ['bot-workspace'],
          blockers: ['ignored-files'],
          lastActivityAt: OLD_ACTIVITY,
          git: { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: NOW }
        },
        { source: 'global', rules, inactiveActionSupported: false },
        NOW
      )
    ).toEqual({ action: 'keep', cause: 'ignored-files', reason: 'bot-workspace' })
  })
})

describe('dedicated bot worktree qualification and human-only fast path', () => {
  it('qualifies clean no-change and closed-pushed bot workers while excluding human and handed-over worktrees', async () => {
    const cleanNoChange = createRealGitRepoAndWorktree({ branch: 'bot/clean' })
    const closedPushed = createRealGitRepoAndWorktree({
      branch: 'bot/closed-pr',
      commitFeature: true,
      pushToRemote: true
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
    const bot = { id: 'bot-1', folderWorkspaceId: 'fw-bot-1' } as Bot
    const db = new OrchestrationDb(':memory:')
    openDbs.push({ close: () => db.close() })
    seedSettledBotWorker(db, 'disp-clean', cleanNoChange.worktreeId)
    seedSettledBotWorker(db, 'disp-closed', closedPushed.worktreeId)

    const prCache = {
      'repo-1::bot/closed-pr': {
        data: makePR({ number: 77, state: 'closed', url: 'https://github.com/org/repo/pull/77' }),
        fetchedAt: NOW
      }
    }
    const evalCase = async (
      repo: Repo,
      worktreeId: string,
      path: string,
      branch: string,
      handedOver = false
    ) => {
      const store = partialRuntimeStore({
        getRepos: () => [repo],
        getBots: () => [bot],
        getGitHubCache: () => ({ pr: prCache, issue: {} }),
        getAllWorkspaceLineage: () =>
          handedOver
            ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
              ({
                [worktreeWorkspaceKey(worktreeId)]: {
                  childWorkspaceKey: worktreeWorkspaceKey(worktreeId),
                  parentWorkspaceKey: folderWorkspaceKey(bot.folderWorkspaceId),
                  capture: { source: 'bot-hand-over', confidence: 'explicit' },
                  origin: 'user',
                  createdAt: 0
                }
              } as unknown as ReturnType<NonNullable<RuntimeStore['getAllWorkspaceLineage']>>)
            : {}
      })
      const workspaces = await collectWorkspaceCleanupWorkspaces({
        store,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
        runtime: {
          getWorktreePs: async () => ({
            truncated: false,
            worktrees: [makeSummary({ worktreeId, repoId: repo.id, path, branch })]
          }),
          getExistingOrchestrationDb: () => db
        } as unknown as OrcaRuntimeService,
        globalRules: getDefaultWorkspaceCleanupRules(),
        now: NOW,
        readPairedFolderChildren: async () => ({ complete: true, children: [] })
      })
      return evaluateWorkspaceCleanup(
        { ...workspaces[0]!.input, lastActivityAt: OLD_ACTIVITY },
        workspaces[0]!.policy,
        NOW
      )
    }

    expect(
      await evalCase(
        cleanNoChange.repo,
        cleanNoChange.worktreeId,
        cleanNoChange.worktreePath,
        'refs/heads/bot/clean'
      )
    ).toEqual({ action: 'delete', reason: 'bot-workspace' })
    expect(
      await evalCase(
        closedPushed.repo,
        closedPushed.worktreeId,
        closedPushed.worktreePath,
        'refs/heads/bot/closed-pr'
      )
    ).toEqual({ action: 'delete', reason: 'bot-workspace' })
    expect(
      await evalCase(
        cleanNoChange.repo,
        cleanNoChange.worktreeId,
        cleanNoChange.worktreePath,
        'refs/heads/bot/clean',
        true
      )
    ).toEqual({ action: 'keep', cause: 'no-rule-matched' })
  })

  it.each([
    { change: 'active dispatch', outcome: 'kept' },
    { change: 'item on a newly bound dispatch', outcome: 'kept' },
    { change: 'pending question', outcome: 'kept' },
    { change: 'pending question after switching rules', outcome: 'kept' },
    { change: 'pending question with a general rule', outcome: 'kept' },
    { change: 'pending question while deletion waits for sleep', outcome: 'kept' },
    { change: 'worker attaches to a general candidate while queued', outcome: 'kept' },
    { change: 'item attaches after the final item snapshot', outcome: 'kept' },
    {
      change: 'an automation item on a local worktree with a same-ID remote twin',
      outcome: 'kept'
    },
    { change: 'cleanup stops while deletion waits for sleep', outcome: 'failed' },
    { change: 'no change', outcome: 'removed' }
  ])('rechecks bot work before removal with $change', async ({ change, outcome }) => {
    const { repo, worktreeId, worktreePath } = createRealGitRepoAndWorktree()
    const db = new OrchestrationDb(':memory:')
    openDbs.push({ close: () => db.close() })
    const items = BotItemsStore.open(':memory:')
    openDbs.push({ close: () => items.dispose() })
    const generalCandidate = change === 'worker attaches to a general candidate while queued'
    const itemOnNewDispatch = change === 'item on a newly bound dispatch'
    const lateItem = change === 'item attaches after the final item snapshot'
    const sameIdRemoteTwin =
      change === 'an automation item on a local worktree with a same-ID remote twin'
    if (!generalCandidate && !sameIdRemoteTwin) {
      seedSettledBotWorker(db, 'finished', worktreeId)
    }

    const summary = makeSummary({
      worktreeId,
      repoId: repo.id,
      path: worktreePath,
      branch: 'refs/heads/bot/task-1'
    })
    const metadata = sameIdRemoteTwin
      ? { state: metadataWithRemoteLegacyOwner(repo, worktreeId) }
      : null
    let duringGitScan: (() => void) | undefined
    const store = partialRuntimeStore({
      getRepos: () => [repo],
      getWorktreeMeta: (id) => metadata?.state.worktreeMeta[id],
      peekWorktreeMetaForHost: (id, hostId) =>
        metadata ? peekWorktreeMetaForHost(metadata, id, hostId) : undefined,
      getWorktreeMetaForHost: (id, hostId) => {
        if (id === worktreeId) {
          const attach = duringGitScan
          duringGitScan = undefined
          attach?.()
        }
        return metadata ? peekWorktreeMetaForHost(metadata, id, hostId) : undefined
      }
    })
    const switchRules = change === 'pending question after switching rules'
    const useGeneralRule =
      generalCandidate || sameIdRemoteTwin || change === 'pending question with a general rule'
    const now = () => NOW + (switchRules || useGeneralRule ? 2 * 24 * 60 * 60 * 1000 : 0)
    const generalRules = {
      ...getDefaultWorkspaceCleanupRules(),
      botWorkspaces: { enabled: false },
      unchanged: { enabled: true, afterDays: 1 }
    }
    const addQuestion = () => {
      db.db
        .prepare(`INSERT INTO question_threads (message_id, run_id, dispatch_id, asker_handle)
                    VALUES ('new-question', 'run-1', 'finished', 'worker:finished')`)
        .run()
    }
    const queue = new WorkspaceLifecycleQueue()
    const queueKey = workspaceLifecycleKey(LOCAL_EXECUTION_HOST_ID, worktreeId)
    const addWorker = () => {
      db.db
        .prepare(`INSERT INTO worker_dispatches (dispatch_id, state, worktree_id)
                  VALUES ('active', 'ready', ?)`)
        .run(worktreeId)
    }
    const itemActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' } as const
    const itemInput = (
      kind: 'dispatch' | 'automation',
      ref: string
    ): Parameters<BotItemsStore['add']>[0] => ({
      ownerBotId: itemActor.botId,
      chatId: itemActor.chatId,
      source: { kind: 'home', title: 'Home' },
      title: 'New work',
      status: 'working',
      links: [{ kind, ref }]
    })
    const makeRemote: BotItemsHostDeps['db']['items'] = (_path, around = (_op, run) => run()) => {
      const methods: Pick<BotItemsRemote, 'add' | 'activeCleanupHolds'> = {
        add: (...args) => {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host's wrapper forwards the typed store result.
          return around('add', async () => items.add(...args), args) as ReturnType<
            BotItemsRemote['add']
          >
        },
        activeCleanupHolds: async (query) => {
          const snapshot = items.activeCleanupHolds(query)
          if (lateItem && queue.hints()[queueKey]?.kind === 'delete') {
            await remote.add(itemInput('dispatch', 'finished'), itemActor)
          }
          return snapshot
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cleanup uses only these two worker operations.
      return methods as BotItemsRemote
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test uses the host only to read and write Bot Items.
    const itemHost = new BotItemsHost({
      db: { items: makeRemote },
      workRuntime: {}
    } as BotItemsHostDeps)
    const remote = itemHost.store(false)
    const stop = new AbortController()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies the host services used by cleanup.
    const runtime = {
      getWorktreePs: async () => ({ truncated: false, worktrees: [summary] }),
      listRepos: () => [repo],
      getExistingOrchestrationDb: () => db,
      botItems: itemHost,
      listConnectedClientSessions: () => [],
      listTerminals: async () => ({ terminals: [], truncated: false }),
      getLocalProvider: () => ({ listProcesses: async () => [] }),
      workspaceLifecycle: queue,
      removeManagedWorktree: async () => {
        git(repo.path, ['worktree', 'remove', worktreePath])
        return {}
      }
    } as unknown as OrcaRuntimeService
    const [workspace] = await collectWorkspaceCleanupWorkspaces({
      runtime,
      store,
      globalRules: useGeneralRule ? generalRules : getDefaultWorkspaceCleanupRules(),
      now: now()
    })
    const reason = useGeneralRule ? 'unchanged' : 'bot-workspace'
    expect(evaluateWorkspaceCleanup(workspace.input, workspace.policy, now())).toEqual({
      action: 'delete',
      reason
    })
    const releaseSleep = Promise.withResolvers<void>()
    const stopWhileQueued = change === 'cleanup stops while deletion waits for sleep'
    let itemWrite: ReturnType<BotItemsStore['add']> | undefined
    const sleep =
      stopWhileQueued ||
      generalCandidate ||
      sameIdRemoteTwin ||
      change === 'pending question while deletion waits for sleep'
        ? queue.submit(queueKey, { kind: 'sleep', run: () => releaseSleep.promise })
        : undefined
    const unsubscribe = sleep
      ? queue.revision.onChange(() => {
          if (queue.hints()[queueKey]?.kind === 'delete') {
            unsubscribe?.()
            try {
              if (stopWhileQueued) {
                stop.abort()
              } else if (generalCandidate) {
                addWorker()
              } else if (sameIdRemoteTwin) {
                itemWrite = items.add(itemInput('automation', 'local-automation'), itemActor)
              } else {
                addQuestion()
              }
            } finally {
              releaseSleep.resolve()
            }
          }
        })
      : undefined
    // The scan reaches the host metadata reader after Git lists the checkout.
    duringGitScan = () => {
      if (change === 'active dispatch') {
        addWorker()
      } else if (itemOnNewDispatch) {
        seedSettledBotWorker(db, 'linked', worktreeId)
        itemWrite = items.add(itemInput('dispatch', 'linked'), itemActor)
      } else if (
        change === 'pending question' ||
        switchRules ||
        change === 'pending question with a general rule'
      ) {
        addQuestion()
      }
    }
    try {
      const [result] = await removeWorkspacesForCleanup({
        runtime,
        store,
        globalRules: () =>
          switchRules || useGeneralRule ? generalRules : getDefaultWorkspaceCleanupRules(),
        now,
        removals: [{ workspace, ref: workspace.ref, reason }],
        signal: stop.signal
      })
      if (itemOnNewDispatch || sameIdRemoteTwin) {
        expect(itemWrite?.created).toBe(true)
      }
      expect(result.outcome).toEqual(
        outcome === 'kept'
          ? {
              outcome,
              keepCause: lateItem ? 'bot-storage-unverified' : 'bot-work-active',
              keptOnRecheck: true
            }
          : outcome === 'failed'
            ? { outcome, error: 'Cleanup stopped before removing this workspace.' }
            : { outcome, reason }
      )
      expect(existsSync(worktreePath)).toBe(outcome !== 'removed')
    } finally {
      unsubscribe?.()
      releaseSleep.resolve()
      await sleep
      duringGitScan = undefined
    }
  })

  it('suppresses empty scheduled run-history writes and PR backfills on human-only hosts under defaults', async () => {
    const historyDir = makeTempDir('orca-cleanup-history-')
    const repo: Repo = {
      id: 'repo-human',
      path: historyDir,
      displayName: 'human-app',
      badgeColor: '#000',
      addedAt: 0
    }
    const humanSummary = makeSummary({
      worktreeId: 'repo-human::/tmp/human-wt',
      repoId: repo.id,
      path: '/tmp/human-wt',
      branch: 'refs/heads/feat/human'
    })
    const pinnedHumanSummary = {
      ...makeSummary({
        worktreeId: 'repo-human::/tmp/human-pinned',
        repoId: repo.id,
        path: '/tmp/human-pinned',
        branch: 'refs/heads/feat/pinned'
      }),
      isPinned: true
    }
    const backfillSpy = vi.fn(async () => ({ worktrees: [], repos: [] }))
    const notifySpy = vi.fn()
    const store = partialRuntimeStore({
      getRepos: () => [repo],
      getSettings: () => ({ workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules() }),
      getGitHubCache: () => ({ pr: {}, issue: {} })
    })
    const runner = new WorkspaceCleanupRunner({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
      runtime: {
        onClientEvent: () => () => {},
        getWorktreePs: async () => ({
          truncated: false,
          worktrees: [humanSummary, pinnedHumanSummary]
        }),
        getExistingOrchestrationDb: () => null,
        listHostPRCacheWorktrees: backfillSpy,
        getRepoPRForBranch: vi.fn(),
        notifyWorkspaceCleanupRunFinished: notifySpy
      } as unknown as OrcaRuntimeService,
      store,
      historyDirectory: historyDir
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
    await (runner as unknown as { execute: (trigger: 'startup') => Promise<unknown> }).execute(
      'startup'
    )
    expect(backfillSpy).not.toHaveBeenCalled()
    expect(notifySpy).not.toHaveBeenCalled()
    expect(await readWorkspaceCleanupRunHistory(historyDir)).toEqual([])
  })

  it('scopes preview repoOverride to one repo, folder siblings, and bot PR backfill without mutating saved policy', async () => {
    const target = createRealGitRepoAndWorktree({ branch: 'feat-target' })
    const other = createRealGitRepoAndWorktree({ branch: 'feat-other' })
    writeFileSync(join(target.repo.path, '.gitignore'), '.env\n')
    git(target.repo.path, ['add', '.gitignore'])
    git(target.repo.path, ['commit', '-m', 'ignore env'])
    git(target.repo.path, ['push', 'origin', 'main'])
    writeFileSync(join(target.worktreePath, '.env'), 'SECRET=1\n')
    git(target.worktreePath, ['merge', '--ff-only', 'main'])
    const merged = {
      ...withEveryRuleOff(getDefaultWorkspaceCleanupRules()),
      merged: { enabled: true }
    }
    Object.assign(target.repo, { id: 'repo-target', workspaceCleanupPolicy: { mode: 'off' } })
    Object.assign(other.repo, {
      id: 'repo-other',
      workspaceCleanupPolicy: { mode: 'custom', rules: merged }
    })
    const now = Date.now() + WORKSPACE_CLEANUP_RULE_GRACE_MS + 60_000
    const dateSpy = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const repos = [target.repo, other.repo]
      const entries = [
        [target, 'feat-target', 1],
        [other, 'feat-other', 2]
      ] as const
      const summaries = entries.map(([e, branch]) =>
        makeSummary({
          worktreeId: `${e.repo.id}::${e.worktreePath}`,
          repoId: e.repo.id,
          path: e.worktreePath,
          branch
        })
      )
      let worktrees = summaries
      let globalPolicy: ReturnType<typeof getDefaultWorkspaceCleanupRules> = {
        ...merged,
        keepWhen: 'uncommitted'
      }
      let db: OrchestrationDb | null = null
      const prCache = Object.fromEntries(
        entries.map(([e, b, number]) => [
          `${e.repo.path}::${b}`,
          { data: makePR({ number }), fetchedAt: now }
        ])
      )
      let botWtId = ''
      let verifiedBot = false
      const runner = new WorkspaceCleanupRunner({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preview stub.
        runtime: {
          getWorktreePs: () => Promise.resolve({ worktrees, truncated: false }),
          getLocalProvider: () => ({ listProcesses: () => Promise.resolve([]) }),
          listTerminals: () => Promise.resolve({ terminals: [], truncated: false }),
          getExistingOrchestrationDb: () => db,
          listOrchestrationWorkerServers: () => Promise.resolve([]),
          hostPRCache: {
            record: () => {},
            backfill: (opts?: { worktreeIds?: readonly string[] }) => {
              verifiedBot ||= Boolean(botWtId && opts?.worktreeIds?.includes(botWtId))
              return Promise.resolve()
            },
            verifiedAt: (_r: unknown, b: string, n: number) =>
              verifiedBot && b === 'refs/heads/bot/closed-pr' && n === 77 ? now : undefined
          }
        } as unknown as OrcaRuntimeService,
        store: partialRuntimeStore({
          getSettings: () => ({ workspaceCleanupPolicy: globalPolicy }),
          getRepos: () => repos,
          getRepo: (id) => repos.find((r) => r.id === id),
          getGitHubCache: () => ({ pr: prCache, issue: {} })
        }),
        historyDirectory: makeTempDir('orca-cleanup-history-')
      })
      const preview = (policy: unknown, repoId = target.repo.id) =>
        runner.preview(undefined, { repoId, policy })
      const previews = await Promise.all([
        preview({ mode: 'custom', rules: { ...merged, keepWhen: 'any-local-files' } }),
        preview({ mode: 'custom', rules: { ...merged, keepWhen: 'uncommitted' } }),
        preview({ mode: 'off' }),
        preview(null)
      ])
      expect(previews.map((p) => p.rows.map((r) => [r.repoId, r.evaluation]))).toEqual([
        [[target.repo.id, { action: 'keep', cause: 'ignored-files', reason: 'merged' }]],
        [[target.repo.id, { action: 'delete', reason: 'merged' }]],
        [[target.repo.id, { action: 'keep', cause: 'project-off' }]],
        [[target.repo.id, { action: 'delete', reason: 'merged' }]]
      ])
      expect(target.repo.workspaceCleanupPolicy).toEqual({ mode: 'off' })
      // Cross-repo folder sibling: Repo A (off) + Repo B (merged) in one folder -> enabling A releases BOTH.
      worktrees = summaries.map((s) => ({
        ...s,
        workspaceLineage: { parentWorkspaceKey: 'folder:shared-1' }
      }))
      const [folderOff, folderGlobal] = await Promise.all([preview({ mode: 'off' }), preview(null)])
      expect(folderOff.rows.map((r) => [r.repoId, r.evaluation.action])).toEqual([
        [target.repo.id, 'keep'],
        [other.repo.id, 'keep']
      ])
      expect(folderGlobal.rows.map((r) => [r.repoId, r.evaluation])).toEqual([
        [target.repo.id, { action: 'delete', reason: 'merged' }],
        [other.repo.id, { action: 'delete', reason: 'merged' }]
      ])
      // Bot-only repoOverride refreshes stale closed PRs even when another repo enables general rules.
      const bot = createRealGitRepoAndWorktree({
        branch: 'bot/closed-pr',
        commitFeature: true,
        pushToRemote: true
      })
      Object.assign(bot.repo, { id: 'repo-bot', workspaceCleanupPolicy: { mode: 'off' } })
      repos.push(bot.repo)
      botWtId = `${bot.repo.id}::${bot.worktreePath}`
      db = new OrchestrationDb(':memory:')
      openDbs.push(db)
      seedSettledBotWorker(db, 'bot-preview', botWtId)
      globalPolicy = getDefaultWorkspaceCleanupRules()
      prCache[`${bot.repo.id}::bot/closed-pr`] = {
        data: makePR({ number: 77, state: 'closed' }),
        fetchedAt: now - 3_600_000
      }
      worktrees = [
        ...summaries,
        makeSummary({
          worktreeId: botWtId,
          repoId: bot.repo.id,
          path: bot.worktreePath,
          branch: 'refs/heads/bot/closed-pr'
        })
      ]
      expect((await preview(null, bot.repo.id)).rows.map((r) => [r.repoId, r.evaluation])).toEqual([
        [bot.repo.id, { action: 'delete', reason: 'bot-workspace' }]
      ])
    } finally {
      dateSpy.mockRestore()
    }
  })
})
