import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { Repo } from '#shared/repository/repo-types'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { canonicalWorktreeIdentity } from '#shared/worktree/identity'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import { getDefaultWorkspaceCleanupRules } from '#shared/workspace-cleanup/workspace-cleanup-policy'
import {
  evaluateWorkspaceCleanup,
  WORKSPACE_CLEANUP_RULE_GRACE_MS
} from '#shared/workspace-cleanup/workspace-cleanup-evaluation'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { BotItemsStore } from '../../bots/items/bot-items-store'
import { BotItemsHost, type BotItemsHostDeps } from '../../bots/items/bot-items-runtime'
import type { BotItemsRemote } from '../../bots/items/bot-items-ops'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { WorkspaceLifecycleQueue } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import { workspaceLifecycleKey } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'
import { collectWorkspaceCleanupWorkspaces } from './workspace-cleanup-run-evidence'
import { peekWorktreeMetaForHost } from '../../persistence/loading-store/worktree-metadata/worktree-identity-metadata'
import { lastKnownWslMappedDrives } from '../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { deleteBranchAfterWorktreeRemoval } from '../../git/worktrees/removal/worktree-branch-removal'

const DAY_MS = 24 * 60 * 60 * 1000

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
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: testGitEnv() }).trim()
}

function createRealGitRepoAndWorktree(options?: {
  branch?: string
  commitFeature?: boolean
  pushToRemote?: boolean
}): { repo: Repo; worktreePath: string; worktreeId: string } {
  const root = makeTempDir('orca-bot-cleanup-')
  const remotePath = join(root, 'remote.git')
  const repoPath = join(root, 'repo')
  // Git lists checkouts with forward slashes on Windows, and a worktree's id carries that path.
  const worktreePath = join(root, 'wt-bot').replaceAll('\\', '/')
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
  const repo = { id: 'repo-1', path: repoPath, displayName: 'app', badgeColor: '#000', addedAt: 0 }
  return { repo, worktreePath, worktreeId: `${repo.id}::${worktreePath}` }
}

function makeSummary(args: {
  worktreeId: string
  repoId: string
  path: string
  branch: string
  createdAt?: number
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
    createdAt: args.createdAt ?? OLD_ACTIVITY - 60_000,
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

function seedSettledBotWorker(
  db: OrchestrationDb,
  dispatchId: string,
  worktreeId: string,
  createdCheckout = true,
  startedAt = OLD_ACTIVITY - 30_000
): void {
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
      JSON.stringify(
        createdCheckout ? [{ kind: 'worktree', id: worktreeId, action: 'created_child' }] : []
      )
    )
  const createdAt = new Date(startedAt).toISOString().replace('T', ' ').slice(0, 19)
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
  it('allows ignored files and named-branch unpushed commits for botWorkspaces while keeping human rules protected', () => {
    const policy = {
      source: 'global' as const,
      rules: {
        ...getDefaultWorkspaceCleanupRules(),
        merged: { enabled: true },
        keepWhen: 'any-local-files' as const
      },
      inactiveActionSupported: true
    }
    const base = {
      lastActivityAt: OLD_ACTIVITY,
      git: { clean: true, upstreamAhead: 1, upstreamBehind: 0, checkedAt: NOW }
    }
    const check = (
      reasons: ('bot-workspace' | 'merged')[],
      blockers: ('ignored-files' | 'unpushed-commits')[]
    ) => evaluateWorkspaceCleanup({ ...base, reasons, blockers }, policy, NOW)
    expect(check(['bot-workspace'], ['unpushed-commits', 'ignored-files'])).toEqual({
      action: 'delete',
      reason: 'bot-workspace'
    })
    expect(check(['merged'], ['ignored-files'])).toEqual({
      action: 'keep',
      cause: 'ignored-files',
      reason: 'merged'
    })
    expect(check(['merged'], ['unpushed-commits'])).toEqual({
      action: 'keep',
      cause: 'unpushed-commits',
      reason: 'merged'
    })
    // Edits hidden from git status are uncommitted work under every rule and policy.
    const atRiskLocalFiles = {
      count: 1,
      samplePaths: ['a'],
      complete: true,
      trackedEdits: true as const
    }
    expect(
      evaluateWorkspaceCleanup(
        {
          ...base,
          git: { ...base.git, atRiskLocalFiles },
          reasons: ['bot-workspace'],
          blockers: ['ignored-files']
        },
        { ...policy, rules: getDefaultWorkspaceCleanupRules() },
        NOW
      )
    ).toEqual({ action: 'keep', cause: 'uncommitted-changes', reason: 'bot-workspace' })
  })
})

// Unanswered, a temp folder's drive other than C: may lead into a stopped WSL distro, and cleanup keeps it.
lastKnownWslMappedDrives.set(tmpdir().charAt(0).toUpperCase(), {
  share: null,
  at: 0,
  lookup: 'read'
})

describe('dedicated bot worktree qualification and human-only fast path', () => {
  installRealWorkerThreadChildProcesses()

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
        getProjects: () => [],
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
      const worktrees = [makeSummary({ worktreeId, repoId: repo.id, path, branch })]
      const workspaces = await collectWorkspaceCleanupWorkspaces({
        store,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
        runtime: {
          parts: {
            events: { clientEvents: { on: () => () => {} } },
            bots: {},
            host: { readStoreInstallationId: async () => undefined },
            orchestration: { getExistingOrchestrationDb: () => db },
            commands: { hostPRCache: null },
            overview: { getWorktreePs: async () => ({ truncated: false, worktrees }) }
          }
        } as unknown as OrcaRuntimeService,
        globalRules: getDefaultWorkspaceCleanupRules(),
        now: NOW,
        readPairedFolderChildren: async () => ({ complete: true, children: [] })
      })
      const { input, policy } = workspaces[0]!
      return evaluateWorkspaceCleanup({ ...input, lastActivityAt: OLD_ACTIVITY }, policy, NOW)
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

  it('removes 8-day settled unmerged and ignored-only bot worktrees while keeping branches, detached commits, edits, and late recheck mutations', async () => {
    const settled = createRealGitRepoAndWorktree({ branch: 'bot/settled', commitFeature: true })
    const settledHead = git(settled.worktreePath, ['rev-parse', 'HEAD'])
    const detached = createRealGitRepoAndWorktree({ branch: 'bot/detached', commitFeature: true })
    git(detached.worktreePath, ['checkout', '--detach', 'HEAD'])
    git(detached.repo.path, ['branch', '-D', 'bot/detached'])
    const tracked = createRealGitRepoAndWorktree({ branch: 'bot/tracked', commitFeature: true })
    writeFileSync(join(tracked.worktreePath, 'feature.txt'), 'unsaved edit\n')
    const untracked = createRealGitRepoAndWorktree({ branch: 'bot/untracked', commitFeature: true })
    writeFileSync(join(untracked.worktreePath, 'draft.txt'), 'untracked\n')
    const ignoredOnly = createRealGitRepoAndWorktree({ branch: 'bot/ignored' })
    writeFileSync(join(ignoredOnly.repo.path, '.gitignore'), '.env\n')
    git(ignoredOnly.repo.path, ['add', '.gitignore'])
    git(ignoredOnly.repo.path, ['commit', '-m', 'ignore env'])
    git(ignoredOnly.worktreePath, ['merge', '--ff-only', 'main'])
    writeFileSync(join(ignoredOnly.worktreePath, '.env'), 'LOCAL_ONLY=1\n')
    const settledBase = 2_000_000_000_000
    const [now6d, now8d] = [settledBase + 6 * DAY_MS, settledBase + 8 * DAY_MS]
    const db = new OrchestrationDb(':memory:')
    openDbs.push({ close: () => db.close() })
    let dispatchSeq = 0
    const collectOne = async (
      wt: ReturnType<typeof createRealGitRepoAndWorktree>,
      branch: string,
      now: number,
      forbidRemove = false
    ) => {
      seedSettledBotWorker(db, `disp-settled-${++dispatchSeq}`, wt.worktreeId)
      const summary = {
        ...makeSummary({
          worktreeId: wt.worktreeId,
          repoId: wt.repo.id,
          path: wt.worktreePath,
          branch
        }),
        createdAt: OLD_ACTIVITY - 60_000,
        lastActivityAt: settledBase
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture provides only lastActivityAt.
      const meta = { lastActivityAt: settledBase } as unknown as WorktreeMeta
      const store = partialRuntimeStore({
        getProjects: () => [],
        getRepos: () => [wt.repo],
        getWorktreeMeta: () => meta
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of host services exercised by cleanup.
      const runtime = {
        parts: {
          events: { clientEvents: { on: () => () => {} } },
          bots: {},
          host: {
            readStoreInstallationId: async () => undefined,
            getLocalProvider: () => ({ listProcesses: async () => [] })
          },
          orchestration: { getExistingOrchestrationDb: () => db },
          queries: { listTerminals: async () => ({ terminals: [], truncated: false }) },
          commands: { hostPRCache: null },
          overview: { getWorktreePs: async () => ({ truncated: false, worktrees: [summary] }) },
          workspaces: {
            workspaceLifecycle: new WorkspaceLifecycleQueue(),
            removeManagedWorktree: async () => {
              if (forbidRemove) {
                throw new Error('must not remove after mutation')
              }
              git(wt.repo.path, ['worktree', 'remove', wt.worktreePath])
              return branch
                ? deleteBranchAfterWorktreeRemoval(
                    wt.repo.path,
                    branch.replace(/^refs\/heads\//, ''),
                    settledHead,
                    {}
                  )
                : {}
            }
          }
        },
        listConnectedClientSessions: () => []
      } as unknown as OrcaRuntimeService
      const [workspace] = await collectWorkspaceCleanupWorkspaces({
        store,
        runtime,
        globalRules: getDefaultWorkspaceCleanupRules(),
        now,
        readPairedFolderChildren: async () => ({ complete: true, children: [] })
      })
      return { workspace: workspace!, store, runtime }
    }
    const evalAt = (entry: Awaited<ReturnType<typeof collectOne>>, now: number) =>
      evaluateWorkspaceCleanup(entry.workspace.input, entry.workspace.policy, now)
    const removeOne = (entry: Awaited<ReturnType<typeof collectOne>>) =>
      removeWorkspacesForCleanup({
        runtime: entry.runtime,
        store: entry.store,
        globalRules: getDefaultWorkspaceCleanupRules,
        now: () => now8d,
        removals: [
          { workspace: entry.workspace, ref: entry.workspace.ref, reason: 'bot-workspace' }
        ]
      }).then((rows) => rows[0]!.outcome)

    const kept = { action: 'keep', cause: 'no-rule-matched' }
    const deleted = { action: 'delete', reason: 'bot-workspace' }
    // Unmerged named-branch bot worktree: kept at 6d, removed at 8d with branch preserved.
    expect(evalAt(await collectOne(settled, 'refs/heads/bot/settled', now6d), now6d)).toEqual(kept)
    const at8d = await collectOne(settled, 'refs/heads/bot/settled', now8d)
    expect(at8d.workspace.input.blockers).toContain('unpushed-commits')
    expect(evalAt(at8d, now8d)).toEqual(deleted)
    expect(await removeOne(at8d)).toEqual({
      outcome: 'removed',
      reason: 'bot-workspace',
      branchKept: 'bot/settled'
    })
    expect(existsSync(settled.worktreePath)).toBe(false)
    expect(git(settled.repo.path, ['rev-parse', '--verify', 'refs/heads/bot/settled'])).toBe(
      settledHead
    )

    // Detached unpushed, tracked edit, and untracked file stay kept at 8d.
    for (const [wt, branch] of [
      [detached, ''],
      [tracked, 'refs/heads/bot/tracked'],
      [untracked, 'refs/heads/bot/untracked']
    ] as const) {
      expect(evalAt(await collectOne(wt, branch, now8d), now8d)).toEqual(kept)
    }

    // Ignored-only bot worktree triggers ignored-files yet is removed under default policy.
    const ignored = await collectOne(ignoredOnly, 'refs/heads/bot/ignored', now8d)
    expect(ignored.workspace.input.blockers).toContain('ignored-files')
    expect(await removeOne(ignored)).toEqual({ outcome: 'removed', reason: 'bot-workspace' })
    expect(existsSync(ignoredOnly.worktreePath)).toBe(false)

    // Recheck catches both late edits and late HEAD detachment (even with a stale summary branch).
    for (const [mutation, mutate] of [
      ['dirty', (p: string) => writeFileSync(join(p, 'feature.txt'), 'late edit\n')],
      ['detach', (p: string) => git(p, ['checkout', '--detach', 'HEAD'])]
    ] as const) {
      const wt = createRealGitRepoAndWorktree({
        branch: `bot/recheck-${mutation}`,
        commitFeature: true
      })
      const entry = await collectOne(wt, `refs/heads/bot/recheck-${mutation}`, now8d, true)
      expect(evalAt(entry, now8d)).toEqual(deleted)
      mutate(wt.worktreePath)
      expect(await removeOne(entry)).toEqual({
        outcome: 'kept',
        keepCause: 'no-rule-matched',
        keptOnRecheck: true
      })
      expect(existsSync(wt.worktreePath)).toBe(true)
    }
  })

  it.each([
    { change: 'active dispatch', outcome: 'kept' },
    { change: 'owed mail on a newly bound dispatch', outcome: 'kept' },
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
    { change: 'an open item on the finished dispatch', outcome: 'removed' },
    { change: 'the option turned off while queued', outcome: 'kept' },
    { change: 'a closed item still owing mail on the finished dispatch', outcome: 'kept' },
    { change: 'a follow-up worker on an open item while queued', outcome: 'kept' },
    { change: 'an open item on the settled dispatch of a reused checkout', outcome: 'kept' },
    { change: 'an open item on a replacement checkout', outcome: 'kept' },
    { change: 'an open item on a checkout replaced while queued', outcome: 'kept' },
    { change: 'an open item on a checkout another worker replaced while queued', outcome: 'kept' },
    { change: 'no change', outcome: 'removed' }
  ])('rechecks bot work before removal with $change', async ({ change, outcome }) => {
    const { repo, worktreeId, worktreePath } = createRealGitRepoAndWorktree()
    const db = new OrchestrationDb(':memory:')
    openDbs.push({ close: () => db.close() })
    const items = BotItemsStore.open(':memory:')
    openDbs.push({ close: () => items.dispose() })
    const generalCandidate = change === 'worker attaches to a general candidate while queued'
    const itemOnNewDispatch = change === 'owed mail on a newly bound dispatch'
    const lateItem = change === 'item attaches after the final item snapshot'
    const sameIdRemoteTwin =
      change === 'an automation item on a local worktree with a same-ID remote twin'
    const owedMail = change === 'a closed item still owing mail on the finished dispatch'
    const followUp = change === 'a follow-up worker on an open item while queued'
    const replacementCheckout = change === 'an open item on a replacement checkout'
    const reusedCheckout =
      replacementCheckout || change === 'an open item on the settled dispatch of a reused checkout'
    const replacedWhileQueued = change.endsWith('replaced while queued')
    const turnOff = change === 'the option turned off while queued'
    let allowOpenItems = true
    if (!generalCandidate && !sameIdRemoteTwin) {
      seedSettledBotWorker(db, 'finished', worktreeId, !reusedCheckout || replacementCheckout)
    }

    const summary = makeSummary({
      worktreeId,
      repoId: repo.id,
      path: worktreePath,
      branch: 'refs/heads/bot/task-1',
      // A person's checkout at the path a worker created and lost; it postdates that worker's start.
      ...(replacementCheckout ? { createdAt: OLD_ACTIVITY - 10_000 } : {})
    })
    const metadata = sameIdRemoteTwin
      ? { state: metadataWithRemoteLegacyOwner(repo, worktreeId) }
      : null
    let duringGitScan: (() => void) | undefined
    const store = partialRuntimeStore({
      getSettings: () => ({ cleanUpWorkspacesWithOpenBotItems: allowOpenItems }),
      getProjects: () => [],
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
      generalCandidate ||
      sameIdRemoteTwin ||
      reusedCheckout ||
      change === 'pending question with a general rule'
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
    if (
      change === 'an open item on the finished dispatch' ||
      followUp ||
      replacedWhileQueued ||
      turnOff
    ) {
      items.add(itemInput('dispatch', 'finished'), itemActor)
    }
    const stop = new AbortController()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies the host services used by cleanup.
    const runtime = {
      parts: {
        events: { clientEvents: { on: () => () => {} } },
        bots: { botItems: itemHost },
        host: {
          readStoreInstallationId: async () => undefined,
          getLocalProvider: () => ({ listProcesses: async () => [] })
        },
        orchestration: { getExistingOrchestrationDb: () => db },
        catalog: { listRepos: () => [repo] },
        queries: { listTerminals: async () => ({ terminals: [], truncated: false }) },
        commands: { hostPRCache: null },
        overview: { getWorktreePs: async () => ({ truncated: false, worktrees: [summary] }) },
        workspaces: {
          workspaceLifecycle: queue,
          removeManagedWorktree: async (
            _selector: string,
            options: { beforePtyStop?: () => Promise<void> }
          ) => {
            // Other rows leave the late check out so they still prove the earlier ones.
            if (turnOff) {
              allowOpenItems = false
            }
            if (
              replacedWhileQueued ||
              turnOff ||
              change === 'an open item on the finished dispatch'
            ) {
              await options.beforePtyStop?.()
            }
            git(repo.path, ['worktree', 'remove', worktreePath])
            return {}
          }
        }
      },
      listConnectedClientSessions: () => []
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
      owedMail ||
      followUp ||
      reusedCheckout ||
      replacedWhileQueued ||
      turnOff ||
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
              } else if (generalCandidate || followUp) {
                addWorker()
              } else if (owedMail) {
                const { uid } = items.add(itemInput('dispatch', 'finished'), itemActor)
                items.ownerStatus({ uids: [uid], to: 'done' }, { kind: 'owner' })
              } else if (sameIdRemoteTwin) {
                itemWrite = items.add(itemInput('automation', 'local-automation'), itemActor)
              } else if (reusedCheckout) {
                itemWrite = items.add(itemInput('dispatch', 'finished'), itemActor)
              } else if (replacedWhileQueued) {
                // A later worker that made this checkout is the newest creator, so only the first read tells it apart.
                if (change.includes('another worker')) {
                  seedSettledBotWorker(db, 'second', worktreeId, true, OLD_ACTIVITY - 10_000)
                }
                summary.createdAt = OLD_ACTIVITY - 10_000
              } else if (!turnOff) {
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
        // A settled dispatch's open item no longer holds; mail it still owes does.
        items.ownerStatus({ uids: [itemWrite.uid], to: 'done' }, { kind: 'owner' })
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
      if (itemOnNewDispatch || sameIdRemoteTwin || reusedCheckout) {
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
})
