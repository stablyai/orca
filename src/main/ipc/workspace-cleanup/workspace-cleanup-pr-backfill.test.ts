import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { PRSnapshotReply } from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import { getWorkspaceCleanupMergeReasons } from '../../../shared/workspace-cleanup/workspace-cleanup'
import { evaluateWorkspaceCleanup } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { HostPRBackfillWorktree } from '../../github/pull-requests/refresh/host-pr-cache-backfill'
import { keepMainRecordedPREntries } from '../../github/pull-requests/refresh/main-recorded-pr-entries'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { collectWorkspaceCleanupWorkspaces } from '../../workspaces/cleanup/workspace-cleanup-run-evidence'
import {
  createWorkspaceCleanupRepoRefs,
  readWorkspaceCleanupMergeEvidence
} from './workspace-cleanup-merge-evidence'
import {
  backfillWorkspaceCleanupPRCache,
  createWorkspaceCleanupPRBackfill
} from './workspace-cleanup-pr-backfill'

const NOW = 10_000_000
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
  const worktreePath = join(root, 'wt-feature')
  execFileSync('git', ['init', '-b', 'main', repoPath], { encoding: 'utf8' })
  writeFileSync(join(repoPath, 'README.md'), 'init\n')
  git(repoPath, ['add', 'README.md'])
  git(repoPath, ['commit', '-m', 'init'])
  git(repoPath, ['worktree', 'add', '-b', 'feat/linked-pr', worktreePath, 'main'])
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
    id: `repo-1::${worktreePath}`,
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

function makeMemoryStore(initial: PersistedState['githubCache']['pr']) {
  let cache: PersistedState['githubCache'] = { pr: initial, issue: {} }
  return {
    getGitHubCache: () => cache,
    setGitHubCache: (next: PersistedState['githubCache']) => {
      cache = next
    }
  }
}

afterEach(() => {
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('workspace cleanup linked-PR backfill and merge safety', () => {
  it('classifies a workspace with a stale null PR cache entry as merged once backfill reads its merged linked PR', async () => {
    const { repo, worktree, headOid } = createRepoWithFeatureWorktree()
    // Looked up before the PR existed: a recent "no PR" entry at the same HEAD.
    const store = makeMemoryStore({
      'repo-1::feat/linked-pr': { data: null, fetchedAt: NOW - 5_000 }
    })
    const repoRefs = createWorkspaceCleanupRepoRefs(repo)
    const before = await readWorkspaceCleanupMergeEvidence(
      worktree,
      repo,
      store.getGitHubCache().pr,
      repoRefs
    )
    expect(getWorkspaceCleanupMergeReasons(before)).toEqual([])

    const getRepoPRForBranch = vi.fn(async (): Promise<PRSnapshotReply> => ({
      kind: 'found',
      pr: makePR({ headSha: headOid }),
      fetchedAt: NOW
    }))
    const backfill = createWorkspaceCleanupPRBackfill(
      store,
      {
        listHostPRCacheWorktrees: async () => ({ worktrees: [worktree], repos: [repo] }),
        getRepoPRForBranch
      },
      () => NOW
    )
    await backfill.backfill({ wait: true })

    const after = await readWorkspaceCleanupMergeEvidence(
      worktree,
      repo,
      store.getGitHubCache().pr,
      repoRefs
    )
    expect(after?.mergedReview).toEqual({ number: 2219, provider: 'github', containsHead: true })
    expect(getWorkspaceCleanupMergeReasons(after)).toEqual(['merged'])
  })

  it('matches the merged rule in cleanup preview/runner when branch cache holds a stale null entry', async () => {
    const { repo, worktree, headOid } = createRepoWithFeatureWorktree()
    const now = Date.now()
    let cache: PersistedState['githubCache'] = {
      pr: { 'repo-1::feat/linked-pr': { data: null, fetchedAt: now - 5_000 } },
      issue: {}
    }
    const store = partialRuntimeStore({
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
    const runtimeStub = {
      hostPRCache: null,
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
            isActive: false,
            isArchived: false,
            lastActivityAt: 0,
            unverifiableTerminalCount: 0,
            agents: []
          }
        ]
      }),
      listHostPRCacheWorktrees: async () => ({ worktrees: [worktree], repos: [repo] }),
      getRepoPRForBranch: vi.fn(async (): Promise<PRSnapshotReply> => ({
        kind: 'found',
        pr: makePR({ headSha: headOid }),
        fetchedAt: now
      })),
      getExistingOrchestrationDb: () => null
    }
    const rules = { ...getDefaultWorkspaceCleanupRules(), merged: { enabled: true } }
    const workspaces = await collectWorkspaceCleanupWorkspaces({
      store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements the runtime members read by collectWorkspaceCleanupWorkspaces.
      runtime: runtimeStub as unknown as OrcaRuntimeService,
      globalRules: rules,
      now,
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    })
    expect(workspaces).toHaveLength(1)
    expect(workspaces[0]?.input.reasons).toContain('merged')
    // Backdate lastActivityAt past the 1-hour grace window (git worktree files were just created).
    const evaluation = evaluateWorkspaceCleanup(
      { ...workspaces[0]!.input, lastActivityAt: 0 },
      workspaces[0]!.policy,
      now
    )
    expect(evaluation).toEqual({ action: 'delete', reason: 'merged' })
  })

  it('reads active-workspace and live-agent state after backfill settles so work started during backfill is kept', async () => {
    const { repo, worktree, headOid } = createRepoWithFeatureWorktree()
    const now = Date.now()
    let cache: PersistedState['githubCache'] = {
      pr: { 'repo-1::feat/linked-pr': { data: null, fetchedAt: now - 5_000 } },
      issue: {}
    }
    const store = partialRuntimeStore({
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
      hostPRCache: null,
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
      }),
      listHostPRCacheWorktrees,
      getRepoPRForBranch: vi.fn(async (): Promise<PRSnapshotReply> => {
        // User activates the workspace and starts an agent while PR backfill is in flight.
        activatedDuringBackfill = true
        return { kind: 'found', pr: makePR({ headSha: headOid }), fetchedAt: now }
      }),
      getExistingOrchestrationDb: () => null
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
    expect(diverged?.mergedReview?.containsHead).toBe(false)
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

  it("keeps main's backfilled answer across stale renderer saves (even after 5 minutes) and isolates stores", async () => {
    const storeA = makeMemoryStore({ 'repo-1::shrimp': { data: null, fetchedAt: 1 } })
    const storeB = makeMemoryStore({ 'repo-1::shrimp': { data: null, fetchedAt: 1 } })
    const repo: Repo = {
      id: 'repo-1',
      path: '/repos/app',
      displayName: 'app',
      badgeColor: '#000',
      addedAt: 0
    }
    const row: HostPRBackfillWorktree = {
      id: 'repo-1::/repos/shrimp',
      repoId: 'repo-1',
      branch: 'refs/heads/shrimp',
      head: 'a'.repeat(40),
      linkedPR: 2219,
      isMainWorktree: false
    }
    const backfill = createWorkspaceCleanupPRBackfill(
      storeA,
      {
        listHostPRCacheWorktrees: async () => ({ worktrees: [row], repos: [repo] }),
        getRepoPRForBranch: async () => ({
          kind: 'found',
          pr: makePR({ headSha: row.head }),
          fetchedAt: NOW
        })
      },
      () => NOW
    )
    await backfill.backfill({ wait: true })

    const staleSave = { pr: { 'repo-1::shrimp': { data: null, fetchedAt: 1 } }, issue: {} }
    // Store A keeps its newer backfilled entry even long after the backfill TTL.
    const keptA = keepMainRecordedPREntries(storeA, staleSave, storeA.getGitHubCache())
    expect(keptA.pr['repo-1::shrimp']?.data?.state).toBe('merged')

    // An echo at the same fetchedAt from one window must not drop protection against another stale window.
    const echoedSave = {
      pr: { 'repo-1::shrimp': { data: makePR({ headSha: row.head }), fetchedAt: NOW } },
      issue: {}
    }
    storeA.setGitHubCache(keepMainRecordedPREntries(storeA, echoedSave, storeA.getGitHubCache()))
    const keptAfterEcho = keepMainRecordedPREntries(storeA, staleSave, storeA.getGitHubCache())
    expect(keptAfterEcho.pr['repo-1::shrimp']?.data?.state).toBe('merged')

    // Store B is completely isolated and unaffected by Store A's recorded entries.
    expect(keepMainRecordedPREntries(storeB, staleSave, storeB.getGitHubCache())).toBe(staleSave)

    // Once the renderer sends a strictly newer entry, it replaces main's entry cleanly.
    const newerSave = { pr: { 'repo-1::shrimp': { data: null, fetchedAt: NOW + 5 } }, issue: {} }
    expect(keepMainRecordedPREntries(storeA, newerSave, storeA.getGitHubCache())).toBe(newerSave)
  })

  it('scopes single-worktree backfill, delegates to orcad hostPRCache, and fails safe on errors/timeouts/aborts', async () => {
    const hostBackfill = vi.fn(async () => undefined)
    const signal = new AbortController().signal
    await backfillWorkspaceCleanupPRCache({
      store: makeMemoryStore({}),
      runtime: { hostPRCache: { backfill: hostBackfill, record: vi.fn() } },
      worktreeId: 'repo-1::/repos/only-this',
      signal
    })
    expect(hostBackfill).toHaveBeenCalledWith({
      wait: true,
      signal,
      worktreeIds: ['repo-1::/repos/only-this']
    })

    const repo: Repo = {
      id: 'repo-1',
      path: '/repos/app',
      displayName: 'app',
      badgeColor: '#000',
      addedAt: 0
    }
    const rowA: HostPRBackfillWorktree = {
      id: 'repo-1::/repos/a',
      repoId: 'repo-1',
      branch: 'refs/heads/a',
      head: 'a'.repeat(40),
      linkedPR: 1,
      isMainWorktree: false
    }
    const rowB: HostPRBackfillWorktree = {
      ...rowA,
      id: 'repo-1::/repos/b',
      branch: 'refs/heads/b',
      linkedPR: 2
    }
    const readPR = vi.fn(async (_repo: string, _branch: string): Promise<PRSnapshotReply> => {
      throw new Error('gh failed')
    })
    const store = makeMemoryStore({})
    await expect(
      backfillWorkspaceCleanupPRCache({
        store,
        runtime: {
          listHostPRCacheWorktrees: async () => ({ worktrees: [rowA, rowB], repos: [repo] }),
          getRepoPRForBranch: readPR
        },
        worktreeId: rowA.id
      })
    ).resolves.toBeUndefined()
    expect(readPR).toHaveBeenCalledTimes(1)
    expect(readPR.mock.calls[0]?.[1]).toBe('refs/heads/a')

    vi.useFakeTimers()
    const hung = createWorkspaceCleanupPRBackfill(
      makeMemoryStore({}),
      {
        listHostPRCacheWorktrees: async () => ({ worktrees: [rowA], repos: [repo] }),
        getRepoPRForBranch: () => new Promise<never>(() => undefined)
      },
      () => NOW
    )
    const waited = hung.backfill({ wait: true })
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(waited).resolves.toBeUndefined()
  })
})
