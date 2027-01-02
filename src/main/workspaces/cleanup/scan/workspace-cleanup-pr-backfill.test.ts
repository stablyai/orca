import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { PRSnapshotReply } from '#shared/github/pull-requests/refresh/pull-request-refresh-types'
import { HOST_PR_BACKFILL_TTL_MS } from '../../../github/pull-requests/refresh/host-pr-cache-read'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { composeWorktreeId } from '#shared/worktree/id'
import { getWorkspaceCleanupMergeReasons } from '#shared/workspace-cleanup/workspace-cleanup'
import { evaluateWorkspaceCleanup } from '#shared/workspace-cleanup/workspace-cleanup-evaluation'
import { getDefaultWorkspaceCleanupRules } from '#shared/workspace-cleanup/workspace-cleanup-policy'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { collectWorkspaceCleanupWorkspaces } from '../workspace-cleanup-run-evidence'
import {
  createWorkspaceCleanupRepoRefs,
  readWorkspaceCleanupMergeEvidence
} from './workspace-cleanup-merge-evidence'
const tempDirs: string[] = []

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

function createRepoWithFeatureWorktree(): {
  repo: Repo
  worktree: Worktree
  headOid: string
} {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-linked-pr-')))
  tempDirs.push(root)
  const repoPath = join(root, 'repo')
  const checkoutPath = join(root, 'wt-feature')
  execFileSync('git', ['init', '-b', 'main', repoPath], { encoding: 'utf8' })
  writeFileSync(join(repoPath, 'README.md'), 'init\n')
  git(repoPath, ['add', 'README.md'])
  git(repoPath, ['commit', '-m', 'init'])
  git(repoPath, ['worktree', 'add', '-b', 'feat/linked-pr', checkoutPath, 'main'])
  // Why: the scan ids worktrees by Git's checkout spelling (C:/… under Git for Windows), not node:path's.
  const worktreePath = git(checkoutPath, ['rev-parse', '--show-toplevel'])
  writeFileSync(join(worktreePath, 'feature.txt'), 'work\n')
  git(worktreePath, ['add', 'feature.txt'])
  git(worktreePath, ['commit', '-m', 'feature work'])
  const headOid = git(worktreePath, ['rev-parse', 'HEAD'])
  const repo: Repo = {
    id: 'repo-1',
    path: repoPath,
    displayName: 'app',
    badgeColor: '#000',
    addedAt: 0
  }
  const worktree: Worktree = {
    id: composeWorktreeId('repo-1', worktreePath),
    repoId: 'repo-1',
    path: worktreePath,
    head: headOid,
    branch: 'refs/heads/feat/linked-pr',
    isBare: false,
    isMainWorktree: false,
    displayName: 'feat/linked-pr',
    comment: '',
    linkedIssue: null,
    linkedPR: 2219,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
  return { repo, worktree, headOid }
}

function makePR(overrides: Partial<PRInfo> = {}): PRInfo {
  return {
    number: 2219,
    title: 'Feature PR',
    state: 'merged',
    url: 'https://github.com/o/r/pull/2219',
    checksStatus: 'success',
    updatedAt: '',
    mergeable: 'UNKNOWN',
    ...overrides
  }
}

afterEach(() => {
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('workspace cleanup linked-PR backfill and merge safety', () => {
  it('reads active-workspace and live-agent state after backfill settles so work started during backfill is kept', async () => {
    const { repo, worktree, headOid } = createRepoWithFeatureWorktree()
    // ast-grep-ignore: test-no-wall-clock -- real git commit times are compared with it
    const now = Date.now()
    let cache: PersistedState['githubCache'] = {
      pr: { 'repo-1::feat/linked-pr': { data: null, fetchedAt: now - 5_000 } },
      issue: {}
    }
    const store = partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => [repo],
      getWorktreeMeta: (id) =>
        id === worktree.id
          ? {
              displayName: worktree.displayName,
              comment: '',
              linkedIssue: null,
              linkedPR: 2219,
              linkedLinearIssue: null,
              isArchived: false,
              isUnread: false,
              isPinned: false,
              sortOrder: 0,
              lastActivityAt: 0
            }
          : undefined,
      getGitHubCache: () => cache,
      setGitHubCache: (next) => {
        cache = next
      }
    })
    let activatedDuringBackfill = false
    const listHostPRCacheWorktrees = vi.fn(async (_ids?: readonly string[]) => ({
      worktrees: [worktree],
      repos: [repo]
    }))
    const runtimeStub = {
      parts: {
        events: { clientEvents: { on: () => () => {} } },
        bots: {},
        host: { readStoreInstallationId: async () => undefined },
        orchestration: { getExistingOrchestrationDb: () => null },
        commands: { hostPRCache: null, listHostPRCacheWorktrees },
        overview: {
          getWorktreePs: async () => ({
            truncated: false,
            worktrees: [
              {
                workspaceKind: 'git' as const,
                worktreeId: worktree.id,
                repoId: repo.id,
                path: worktree.path,
                displayName: worktree.displayName,
                branch: worktree.branch,
                isMainWorktree: false,
                isPinned: false,
                isActive: activatedDuringBackfill,
                isArchived: false,
                lastActivityAt: 0,
                unverifiableTerminalCount: 0,
                agents: activatedDuringBackfill
                  ? [{ paneKey: 'pane-1', state: 'working' as const }]
                  : []
              }
            ]
          })
        }
      },
      getRepoPRForBranch: vi.fn(async (): Promise<PRSnapshotReply> => {
        // User activates the workspace and starts an agent while PR backfill is in flight.
        activatedDuringBackfill = true
        return { kind: 'found', pr: makePR({ headSha: headOid }), fetchedAt: now }
      })
    }
    const rules = { ...getDefaultWorkspaceCleanupRules(), merged: { enabled: true } }
    const workspaces = await collectWorkspaceCleanupWorkspaces({
      store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements the runtime members read by collectWorkspaceCleanupWorkspaces.
      runtime: runtimeStub as unknown as OrcaRuntimeService,
      globalRules: rules,
      now,
      worktreeId: worktree.id,
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    })
    expect(listHostPRCacheWorktrees).toHaveBeenCalledWith([worktree.id])
    expect(workspaces[0]?.input.blockers).toContain('active-workspace')
    expect(workspaces[0]?.input.blockers).toContain('live-agent')
    const evaluation = evaluateWorkspaceCleanup(
      { ...workspaces[0]!.input, lastActivityAt: 0 },
      workspaces[0]!.policy,
      now
    )
    expect(evaluation).toEqual({ action: 'keep', cause: 'active-workspace', reason: 'merged' })
  })

  it('never classifies a workspace as merged when HEAD diverged after merge, PR is closed/open, or linkedPR differs from an older merged PR', async () => {
    const { repo, worktree, headOid } = createRepoWithFeatureWorktree()
    const repoRefs = createWorkspaceCleanupRepoRefs(repo)

    // 1. New commit pushed after PR merged (PR headSha != current HEAD).
    const diverged = await readWorkspaceCleanupMergeEvidence(
      worktree,
      repo,
      { 'repo-1::feat/linked-pr': { data: makePR({ headSha: 'b'.repeat(40) }) } },
      repoRefs
    )
    expect(diverged?.mergedReview).toEqual({
      number: 2219,
      provider: 'github',
      containsHead: false
    })
    expect(getWorkspaceCleanupMergeReasons(diverged)).toEqual([])

    // 2. Closed without merging.
    const closed = await readWorkspaceCleanupMergeEvidence(
      worktree,
      repo,
      { 'repo-1::feat/linked-pr': { data: makePR({ state: 'closed', headSha: headOid }) } },
      repoRefs
    )
    expect(closed?.mergedReview).toBeUndefined()
    expect(getWorkspaceCleanupMergeReasons(closed)).toEqual([])

    // 3. Branch cache still holds an older merged PR #100 at HEAD, while worktree links open PR #2219.
    const mismatched = await readWorkspaceCleanupMergeEvidence(
      worktree,
      repo,
      {
        'repo-1::feat/linked-pr': {
          data: makePR({ number: 100, state: 'merged', headSha: headOid })
        }
      },
      repoRefs
    )
    expect(mismatched?.mergedReview).toBeUndefined()
    expect(getWorkspaceCleanupMergeReasons(mismatched)).toEqual([])

    // 4. Unlinked / suppressed PR.
    const suppressed = await readWorkspaceCleanupMergeEvidence(
      { ...worktree, linkedPR: null, suppressedGitHubPR: 2219 },
      repo,
      { 'repo-1::feat/linked-pr': { data: makePR({ headSha: headOid }) } },
      repoRefs
    )
    expect(suppressed?.mergedReview).toBeUndefined()
    expect(getWorkspaceCleanupMergeReasons(suppressed)).toEqual([])
  })

  it('protects clean pushed inactive human workspaces with open or draft reviews from auto-deletion while allowing merged, closed, or suppressed reviews', async () => {
    const { repo, worktree, headOid } = createRepoWithFeatureWorktree()
    // Mark HEAD as pushed to a remote ref so only open-pr can protect it from inactive deletion.
    git(repo.path, ['update-ref', 'refs/remotes/origin/feat/linked-pr', headOid])
    // ast-grep-ignore: test-no-wall-clock -- real git commit times are compared with it
    const now = Date.now()
    const inactiveRules = {
      ...getDefaultWorkspaceCleanupRules(),
      inactive: { enabled: true, afterDays: 30, action: 'delete' as const }
    }

    const evaluateWithPR = async (
      pr: PRInfo | null,
      metaOverrides: { linkedPR?: number | null; suppressedGitHubPR?: number } = {},
      rules = inactiveRules
    ) => {
      const store = partialRuntimeStore({
        getProjects: () => [],
        getRepos: () => [repo],
        getWorktreeMeta: (id) =>
          id === worktree.id
            ? {
                displayName: worktree.displayName,
                comment: '',
                linkedIssue: null,
                linkedPR: metaOverrides.linkedPR ?? null,
                ...(metaOverrides.suppressedGitHubPR !== undefined
                  ? { suppressedGitHubPR: metaOverrides.suppressedGitHubPR }
                  : {}),
                linkedLinearIssue: null,
                isArchived: false,
                isUnread: false,
                isPinned: false,
                sortOrder: 0,
                lastActivityAt: 0
              }
            : undefined,
        getGitHubCache: () => ({
          pr: { 'repo-1::feat/linked-pr': { data: pr, fetchedAt: now } },
          issue: {}
        })
      })
      const runtimeStub = {
        parts: {
          events: { clientEvents: { on: () => () => {} } },
          bots: {},
          host: { readStoreInstallationId: async () => undefined },
          orchestration: { getExistingOrchestrationDb: () => null },
          commands: { hostPRCache: null },
          overview: {
            getWorktreePs: () =>
              Promise.resolve({
                truncated: false,
                worktrees: [
                  {
                    workspaceKind: 'git' as const,
                    worktreeId: worktree.id,
                    repoId: repo.id,
                    path: worktree.path,
                    displayName: worktree.displayName,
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
        }
      }
      const workspaces = await collectWorkspaceCleanupWorkspaces({
        store,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements the runtime members read by collectWorkspaceCleanupWorkspaces.
        runtime: runtimeStub as unknown as OrcaRuntimeService,
        globalRules: rules,
        now,
        readPairedFolderChildren: () => Promise.resolve({ complete: true, children: [] })
      })
      expect(workspaces).toHaveLength(1)
      return {
        blockers: workspaces[0]!.input.blockers,
        evaluation: evaluateWorkspaceCleanup(
          { ...workspaces[0]!.input, lastActivityAt: 0 },
          workspaces[0]!.policy,
          now
        )
      }
    }

    const openResults = await Promise.all(
      (['open', 'draft'] as const).map((state) =>
        evaluateWithPR(makePR({ state, headSha: headOid }))
      )
    )
    for (const result of openResults) {
      expect(result.blockers).toContain('open-pr')
      expect(result.evaluation).toEqual({ action: 'keep', cause: 'open-pr', reason: 'inactive' })
    }

    const settledResults = await Promise.all(
      (['merged', 'closed'] as const).map((state) =>
        evaluateWithPR(makePR({ state, headSha: headOid }))
      )
    )
    for (const result of settledResults) {
      expect(result.blockers).not.toContain('open-pr')
      expect(result.evaluation).toEqual({ action: 'delete', reason: 'inactive' })
    }

    // Suppressed (unlinked) open PR must not keep an inactive workspace.
    const suppressed = await evaluateWithPR(makePR({ state: 'open', headSha: headOid }), {
      linkedPR: null,
      suppressedGitHubPR: 2219
    })
    expect(suppressed.blockers).not.toContain('open-pr')
    expect(suppressed.evaluation).toEqual({ action: 'delete', reason: 'inactive' })

    // Even when commits already landed on main, a new open PR still protects the workspace from merged/unchanged/inactive rules.
    git(repo.path, ['merge', '--ff-only', 'feat/linked-pr'])
    const landedWithNewOpenPr = await evaluateWithPR(
      makePR({ number: 2220, state: 'open', headSha: headOid }),
      { linkedPR: 2220 },
      { ...inactiveRules, merged: { enabled: true }, unchanged: { enabled: true, afterDays: 1 } }
    )
    expect(landedWithNewOpenPr.blockers).toContain('open-pr')
    expect(landedWithNewOpenPr.evaluation).toEqual({
      action: 'keep',
      cause: 'open-pr',
      reason: 'unchanged'
    })
  })
})

function createColdBotScan() {
  const { repo, worktree, headOid } = createRepoWithFeatureWorktree()
  worktree.linkedPR = null
  const now = Date.now() + 2 * 60 * 60 * 1000
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  const origin = { owner: 'o', repo: 'r' }
  const getRepoSlug = vi.fn(async () => origin)
  const merged = makePR({
    headRefName: 'feat/linked-pr',
    headSha: 'b'.repeat(40),
    prRepo: origin,
    headRepo: origin
  })
  const scan = async (pr: PRInfo, cachedPRs: PersistedState['githubCache']['pr'] = {}) => {
    let cache: PersistedState['githubCache'] = { pr: cachedPRs, issue: {} }
    const store = partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => [repo],
      getWorktreeMeta: () => ({
        ...worktree,
        botOwner: { how: 'created', installationId: 'host', botId: 'bot' }
      }),
      getGitHubCache: () => cache,
      setGitHubCache: (next) => {
        cache = next
      }
    })
    const runtime = {
      parts: {
        events: { clientEvents: { on: () => () => {} } },
        bots: {},
        host: { readStoreInstallationId: async () => 'host' },
        orchestration: { getExistingOrchestrationDb: () => null },
        commands: {
          hostPRCache: null,
          listHostPRCacheWorktrees: async () => ({ worktrees: [worktree], repos: [repo] })
        },
        overview: {
          getWorktreePs: async () => ({
            truncated: false,
            worktrees: [
              {
                ...worktree,
                workspaceKind: 'git',
                worktreeId: worktree.id,
                agents: [],
                isActive: false,
                unverifiableTerminalCount: 0
              }
            ]
          })
        }
      },
      getRepoSlug,
      getRepoPRForBranch: async ({ currentHeadOid }: { currentHeadOid: string }) =>
        currentHeadOid === headOid
          ? { kind: 'found', pr, fetchedAt: now }
          : { kind: 'no-pr', fetchedAt: now }
    }
    const [row] = await collectWorkspaceCleanupWorkspaces({
      store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture implements the cleanup scan's runtime reads.
      runtime: runtime as unknown as OrcaRuntimeService,
      globalRules: { ...getDefaultWorkspaceCleanupRules(), merged: { enabled: true } },
      now,
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    })
    return evaluateWorkspaceCleanup(row!.input, row!.policy, now)
  }
  return { scan, getRepoSlug, merged, headOid, now }
}

it('only credits a cold bot branch for a merged PR proving this checkout in the same repository', async () => {
  const { scan, merged, headOid } = createColdBotScan()
  expect((await scan(merged)).action).toBe('keep')
  expect((await scan({ ...merged, state: 'closed', headSha: headOid })).action).toBe('keep')
  expect(
    (await scan({ ...merged, headSha: headOid, headRepo: { owner: 'fork', repo: 'r' } })).action
  ).toBe('keep')
  expect((await scan({ ...merged, headSha: headOid, headRefName: 'other' })).action).toBe('keep')
  expect(await scan({ ...merged, headSha: headOid })).toEqual({
    action: 'delete',
    reason: 'bot-workspace'
  })
  expect(await scan({ ...merged, confirmedContainedHeadOid: headOid })).toEqual({
    action: 'delete',
    reason: 'bot-workspace'
  })
})

it('discovers an externally merged PR when the cached miss expires', async () => {
  const { scan, getRepoSlug, merged, headOid, now } = createColdBotScan()
  const key = 'repo-1::feat/linked-pr'
  const fetchedAt = now - HOST_PR_BACKFILL_TTL_MS
  const found = { ...merged, headSha: headOid }
  expect((await scan(found, { [key]: { data: null, fetchedAt: fetchedAt + 1 } })).action).toBe(
    'keep'
  )
  expect(getRepoSlug).not.toHaveBeenCalled()
  expect(await scan(found, { [key]: { data: null, fetchedAt } })).toEqual({
    action: 'delete',
    reason: 'bot-workspace'
  })
})

it('preserves an open PR cached while merged PR discovery is in flight', async () => {
  const { scan, getRepoSlug, merged, headOid, now } = createColdBotScan()
  const cachedPRs: PersistedState['githubCache']['pr'] = {}
  getRepoSlug.mockImplementationOnce(async () => {
    cachedPRs['repo-1::feat/linked-pr'] = { data: makePR({ state: 'open' }), fetchedAt: now }
    return { owner: 'o', repo: 'r' }
  })
  expect((await scan({ ...merged, headSha: headOid }, cachedPRs)).action).toBe('keep')
  expect(getRepoSlug).toHaveBeenCalled()
})
