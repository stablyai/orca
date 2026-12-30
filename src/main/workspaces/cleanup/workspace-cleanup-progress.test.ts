import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { registerDraftCoverage } from '../removal/guarded-cleanup'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorkspaceCleanupRun } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { Worktree } from '../../../shared/worktree/types'
import { createWorkspaceCleanupRepoRefs } from './scan/workspace-cleanup-merge-evidence'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { fixture } from '../../persistence/loading-store/profile-writing/profile-state-delayed-authority-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { WorkspaceLifecycleQueue } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import { WorkspaceCleanupProgress } from './workspace-cleanup-progress'
import { deferStartupRun } from './workspace-cleanup-run-schedule'
import { filterScopedCleanupDecided } from './workspace-cleanup-run-gate'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'

vi.mock(import('./workspace-cleanup-removal-sizes'), () => ({
  measureRemovalSizes: async () => {}
}))

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const T0 = Date.UTC(2030, 0, 1)

let root: string
let progressFile: string

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance'], now: T0 })
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-progress-')))
  progressFile = join(root, 'orca-workspace-cleanup-progress.json')
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
})

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  }).trim()
}

function commit(cwd: string, file: string): string {
  writeFileSync(join(cwd, file), `${file}\n`)
  git(cwd, ['add', file])
  git(cwd, ['commit', '-m', file])
  return git(cwd, ['rev-parse', 'HEAD'])
}

/** A worktree whose one commit landed on the base as a squash, so the merged rule matches it. */
function createMergedWorktree(): { repo: Repo; worktree: Worktree } {
  const repoPath = join(root, 'repo')
  const worktreePath = join(root, 'wt')
  execFileSync('git', ['init', '-b', 'main', repoPath])
  commit(repoPath, 'base.txt')
  git(repoPath, ['worktree', 'add', '-b', 'feature', worktreePath, 'main'])
  const head = commit(worktreePath, 'work.txt')
  git(repoPath, ['merge', '--squash', 'feature'])
  git(repoPath, ['commit', '-m', 'squash'])
  git(repoPath, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  const repo: Repo = {
    id: 'progress-repo',
    path: repoPath,
    displayName: 'app',
    badgeColor: '',
    addedAt: 0
  }
  const worktree: Worktree = {
    id: `${repo.id}::${worktreePath}`,
    repoId: repo.id,
    path: worktreePath,
    head,
    branch: 'refs/heads/feature',
    baseRef: 'origin/main',
    isBare: false,
    isMainWorktree: false,
    displayName: 'feature',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
  return { repo, worktree }
}

it('durably saves the new rules before deleting only the confirmed workspace', async () => {
  const { repo, worktree } = createMergedWorktree()
  const oldMatch = join(root, 'previous-rule')
  git(repo.path, ['worktree', 'add', '-b', 'previous-rule', oldMatch, 'main'])
  const { store, authority, readState } = await fixture()
  store.addRepo(repo)
  const expectedRules = {
    ...getDefaultWorkspaceCleanupRules(),
    unchanged: { enabled: true, afterDays: 1 }
  }
  await store.updateSettingsAndFlush({ workspaceCleanupPolicy: expectedRules })
  const entries = [
    worktree,
    {
      ...worktree,
      id: `${repo.id}::${oldMatch}`,
      path: oldMatch,
      branch: 'refs/heads/previous-rule'
    }
  ]
  const runner = new WorkspaceCleanupRunner({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime fixture supplies the host subset used to read and remove real Git worktrees.
    runtime: {
      parts: {
        bots: {},
        host: {
          readStoreInstallationId: async () => undefined,
          getLocalProvider: () => ({ listProcesses: async () => [] })
        },
        orchestration: { getExistingOrchestrationDb: () => null },
        queries: { listTerminals: async () => ({ terminals: [], truncated: false }) },
        commands: { hostPRCache: null },
        events: {
          clientEvents: { on: () => () => {} },
          notifyWorkspaceCleanupRunFinished: () => {}
        },
        overview: {
          getWorktreePs: async () => ({
            truncated: false,
            worktrees: entries
              .filter(({ path }) => existsSync(path))
              .map((entry) => ({
                ...entry,
                workspaceKind: 'git',
                worktreeId: entry.id,
                agents: [],
                isActive: false,
                unverifiableTerminalCount: 0
              }))
          })
        },
        workspaces: {
          workspaceLifecycle: new WorkspaceLifecycleQueue(),
          removeManagedWorktree: async (selector: string) => {
            expect(readState().settings.workspaceCleanupPolicy.merged.enabled).toBe(true)
            const entry = entries.find((candidate) => selector === `id:${candidate.id}`)
            if (!entry) {
              throw new Error('Unexpected worktree')
            }
            git(repo.path, ['worktree', 'remove', entry.path])
            return {}
          }
        }
      },
      listConnectedClientSessions: () => []
    } as unknown as OrcaRuntimeService,
    store,
    historyDirectory: root
  })
  const input = {
    expectedRules,
    rules: { ...expectedRules, merged: { enabled: true } },
    worktreeIds: [worktree.id],
    expectedBranches: { [worktree.id]: 'feature' },
    timeoutMs: MINUTE
  }

  expect(
    (await runner.preview(input.rules)).rows.filter((row) => row.evaluation.action === 'delete')
  ).toHaveLength(2)
  authority.failNextWrite()
  expect(await runner.applyRules(input)).toEqual({ status: 'not-saved' })
  expect(existsSync(worktree.path)).toBe(true)
  expect(readState().settings.workspaceCleanupPolicy.merged.enabled).toBe(false)

  const gate = authority.pause()
  const pendingWrite = store.updateSettingsAndFlush({ theme: 'light' })
  await gate.started.promise
  const pendingApply = runner.applyRules(input)
  vi.advanceTimersByTime(MINUTE)
  gate.finish.resolve()
  await pendingWrite
  expect(await pendingApply).toEqual({ status: 'not-saved' })
  expect(existsSync(worktree.path)).toBe(true)

  // A replaced checkout on a different branch at the same path is kept instead of deleted.
  expect(
    await runner.applyRules({
      ...input,
      expectedBranches: { [worktree.id]: 'other-branch' }
    })
  ).toEqual({
    status: 'done',
    deleted: 0,
    freedBytes: 0,
    kept: 1
  })
  expect(existsSync(worktree.path)).toBe(true)
  await store.updateSettingsAndFlush({ workspaceCleanupPolicy: expectedRules })

  // A checkout discovered without draft history must survive even when its branch matches.
  expect(await runner.applyRules(input)).toEqual({
    status: 'done',
    deleted: 0,
    freedBytes: 0,
    kept: 1
  })
  expect(existsSync(worktree.path)).toBe(true)
  await store.updateSettingsAndFlush({ workspaceCleanupPolicy: expectedRules })
  const meta = store.setWorktreeMeta(hostWorktreeTarget({ id: worktree.id, hostId: 'local' }), {
    instanceId: 'test-cleanup-instance'
  })
  await registerDraftCoverage(store.getProfileStorageDirectory(), {
    id: worktree.id,
    host: 'local',
    instance: meta.instanceId!,
    roots: [worktree.path]
  })
  expect(await runner.applyRules(input)).toEqual({
    status: 'done',
    deleted: 1,
    freedBytes: 0,
    kept: 0
  })
  expect(existsSync(worktree.path)).toBe(false)
  expect(existsSync(oldMatch)).toBe(true)

  // Single-member local folder is kept in scope; multi-member folder holds all siblings on any branch mismatch.
  const soloFolder = {
    workspace: { localFolderKey: 'folder:solo', folderSiblings: [] as const },
    ref: { worktreeId: 'wt-solo', branch: 'feat-solo' }
  }
  const pairA = {
    workspace: { localFolderKey: 'folder:pair', folderSiblings: ['local|wt-a', 'local|wt-b'] },
    ref: { worktreeId: 'wt-a', branch: 'feat-a' }
  }
  const pairB = {
    workspace: { localFolderKey: 'folder:pair', folderSiblings: ['local|wt-a', 'local|wt-b'] },
    ref: { worktreeId: 'wt-b', branch: 'feat-b-replaced' }
  }
  expect(
    filterScopedCleanupDecided([soloFolder, pairA, pairB], {
      ids: new Set(['wt-solo', 'wt-a', 'wt-b']),
      expectedBranches: { 'wt-solo': 'feat-solo', 'wt-a': 'feat-a', 'wt-b': 'feat-b' }
    }).map(({ ref }) => ref.worktreeId)
  ).toEqual(['wt-solo'])
})

it('resumes answers on their original clock after a restart, and re-reads what changed or expired', async () => {
  const { repo, worktree } = createMergedWorktree()

  /** One launch at `now`: the hourly pass's answer for the row, saved before this resolves. */
  const launch = async (now: number, row: Worktree): Promise<number | undefined> => {
    vi.setSystemTime(now)
    const progress = new WorkspaceCleanupProgress(root, new AbortController().signal)
    let checkedAt: number | undefined
    await progress.load()
    rmSync(progressFile, { force: true })
    await progress.measureRun(async () => {
      const pass = await progress.beginPass('hourly', now)
      const evidence = await pass
        .forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo))
        .read(row, null, {
          readLocal: async () => ({
            clean: true,
            upstreamAhead: null,
            upstreamBehind: null,
            checkedAt: now,
            dirtyFileCount: 0,
            atRiskLocalFiles: { count: 0, samplePaths: [], complete: true }
          }),
          readRefs: async () => ({
            merge: { headInDefaultBranch: true, aheadOfDefault: 1 },
            unpushed: null
          })
        })
      checkedAt = evidence && evidence !== 'deferred' ? evidence.local.checkedAt : undefined
      pass.commit([row.id])
      progress.noteRun({
        id: 'run',
        trigger: 'hourly',
        startedAt: now,
        finishedAt: now,
        counts: { removed: 0, archived: 0, kept: 1, failed: 0 },
        freedBytes: 0,
        rows: []
      })
      return {}
    })
    await vi.waitFor(() => expect(existsSync(progressFile)).toBe(true))
    return checkedAt
  }

  expect(await launch(T0, worktree)).toBe(T0)

  // The pass left no run history, yet the next launch still waits out its idle hour.
  vi.setSystemTime(T0 + 10 * MINUTE)
  const restarted = new WorkspaceCleanupProgress(root, new AbortController().signal)
  const delays: number[] = []
  await deferStartupRun(root, restarted.load(), (delayMs) => delays.push(delayMs))
  expect(delays).toEqual([50 * MINUTE])

  // Saving again at 17 hours does not renew the answer past a day.
  expect(await launch(T0 + 17 * HOUR, worktree)).toBe(T0)
  expect(await launch(T0 + 24 * HOUR, worktree)).toBe(T0 + 24 * HOUR)

  const moved = { ...worktree, head: commit(worktree.path, 'more.txt') }
  expect(await launch(T0 + 25 * HOUR, moved)).toBe(T0 + 25 * HOUR)
})

const SAVED = {
  version: 1,
  lastRun: { startedAt: T0 - 2 * MINUTE, finishedAt: T0 - MINUTE },
  readBudget: 20,
  rows: []
}

it.each([
  ['a torn file', '{"version":1,"rows":['],
  ['another version', JSON.stringify({ ...SAVED, version: 2 })],
  [
    'a run dated in the future',
    JSON.stringify({ ...SAVED, lastRun: { startedAt: T0, finishedAt: T0 + MINUTE } })
  ]
])('starts clean from %s', async (_case, contents) => {
  const load = () => new WorkspaceCleanupProgress(root, new AbortController().signal).load()
  writeFileSync(progressFile, JSON.stringify(SAVED))
  expect(await load()).toEqual({ startedAt: T0 - 2 * MINUTE, finishedAt: T0 - MINUTE })

  writeFileSync(progressFile, contents)
  expect(await load()).toBeNull()
})

it('never removes a dirty workspace that a saved answer calls clean', async () => {
  // Past the activity grace hour, measured from the files this test writes.
  vi.useRealTimers()
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * HOUR })
  const { repo, worktree } = createMergedWorktree()
  const draft = join(worktree.path, 'work.txt')
  writeFileSync(draft, 'unsaved edit\n')
  // Settle the index now: a status that rewrites it mid-test would retire the saved answer.
  git(worktree.path, ['status'])
  const startRunner = (): WorkspaceCleanupRunner => {
    const runner = new WorkspaceCleanupRunner({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
      runtime: {
        parts: {
          bots: {},
          host: {
            readStoreInstallationId: async () => undefined,
            getLocalProvider: () => ({ listProcesses: async () => [] })
          },
          orchestration: { getExistingOrchestrationDb: () => null },
          queries: { listTerminals: async () => ({ terminals: [], truncated: false }) },
          commands: { hostPRCache: null },
          events: {
            clientEvents: { on: () => () => {} },
            notifyWorkspaceCleanupRunFinished: () => {}
          },
          overview: {
            getWorktreePs: async () => ({
              truncated: false,
              worktrees: [
                {
                  workspaceKind: 'git',
                  worktreeId: worktree.id,
                  repoId: repo.id,
                  path: worktree.path,
                  displayName: 'feature',
                  branch: worktree.branch,
                  isMainWorktree: false,
                  isPinned: false,
                  isActive: false,
                  isArchived: false,
                  lastActivityAt: 0,
                  unverifiableTerminalCount: 0,
                  agents: []
                }
              ]
            })
          }
        },
        listConnectedClientSessions: () => []
      } as unknown as OrcaRuntimeService,
      store: partialRuntimeStore({
        getProjects: () => [],
        getRepos: () => [repo],
        getSettings: () => ({
          workspaceCleanupPolicy: {
            ...getDefaultWorkspaceCleanupRules(),
            merged: { enabled: true }
          }
        })
      }),
      historyDirectory: root
    })
    runner.start()
    return runner
  }

  const before = startRunner()
  const firstRun = await before.runNow('run-now')
  expect(firstRun.rows).toMatchObject([
    { outcome: 'kept', reason: 'merged', keepCause: 'uncommitted-changes' }
  ])
  await vi.waitFor(() => expect(existsSync(progressFile)).toBe(true))
  before.stop()

  const saved = JSON.parse(readFileSync(progressFile, 'utf8'))
  saved.rows[0].entry.local.clean = true
  saved.rows[0].entry.local.dirtyFileCount = 0
  writeFileSync(progressFile, JSON.stringify(saved))

  const after = startRunner()
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test invokes the private scheduled entry; only scheduled runs use saved answers.
    const scheduled = after as unknown as {
      execute: (trigger: 'startup') => Promise<WorkspaceCleanupRun>
    }
    const run = await scheduled.execute('startup')
    // keptOnRecheck: the forged answer nominated it, and the fresh read before removal kept it.
    expect(run.rows).toMatchObject([
      { outcome: 'kept', keepCause: 'uncommitted-changes', keptOnRecheck: true }
    ])
    expect(readFileSync(draft, 'utf8')).toBe('unsaved edit\n')
  } finally {
    after.stop()
  }
})
