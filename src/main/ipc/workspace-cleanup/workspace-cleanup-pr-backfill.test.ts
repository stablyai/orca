import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deriveGitRemoteIdentity } from '../../../shared/git/remotes/git-remote-identity'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { PRSnapshotReply } from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import { composeWorktreeId } from '../../../shared/worktree/id'
import { getWorkspaceCleanupMergeReasons } from '../../../shared/workspace-cleanup/workspace-cleanup'
import { evaluateWorkspaceCleanup } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { HostPRBackfillWorktree } from '../../github/pull-requests/refresh/host-pr-cache-backfill'
import { keepMainRecordedPREntries } from '../../github/pull-requests/refresh/main-recorded-pr-entries'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { captureAcceptedCheckoutGuard } from '../../workspaces/removal/worktree-removal-gitdir-identity'
import {
  CleanupHeadMismatch,
  guardCleanupHead
} from '../../workspaces/removal/worktree-removal-head-guard'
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
  it("uses the local default's tracked remote, preserving the verified head of a merged PR", async () => {
    const { repo, worktree, headOid } = createRepoWithFeatureWorktree()
    for (const remote of ['gitea', 'mirror']) {
      git(repo.path, ['remote', 'add', remote, `https://example.com/${remote}/repo.git`])
      git(repo.path, [
        'update-ref',
        `refs/remotes/${remote}/main`,
        remote === 'mirror' ? headOid : 'main'
      ])
      git(repo.path, ['remote', 'set-head', remote, 'main'])
    }
    git(repo.path, ['branch', '--set-upstream-to=gitea/main', 'main'])
    repo.gitRemoteIdentity = deriveGitRemoteIdentity(git(repo.path, ['remote', '-v']))!
    const read = (cache: PersistedState['githubCache']['pr'] = {}) =>
      readWorkspaceCleanupMergeEvidence(worktree, repo, cache, createWorkspaceCleanupRepoRefs(repo))

    expect(await read()).toEqual({ headInDefaultBranch: false, aheadOfDefault: 1 })
    git(repo.path, ['remote', 'set-head', 'gitea', '-d'])
    git(repo.path, ['update-ref', 'refs/remotes/gitea/main', headOid])
    expect(await read()).toEqual({ headInDefaultBranch: false, aheadOfDefault: 1 })
    git(repo.path, ['remote', 'set-head', 'gitea', 'main'])
    const landed = await read()
    expect(landed).toEqual({
      headInDefaultBranch: true,
      aheadOfDefault: 0,
      trackedDefaultHead: { branch: worktree.branch, head: headOid }
    })
    const reviewed = await read({
      'repo-1::feat/linked-pr': { data: makePR({ headSha: headOid }), fetchedAt: NOW }
    })
    expect(reviewed?.mergedReview?.headOid).toBe(headOid)

    git(repo.path, ['config', '--add', 'branch.main.merge', 'refs/heads/other'])
    const ambiguous = await read()
    git(repo.path, ['config', '--replace-all', 'branch.main.merge', 'refs/heads/main'])
    git(repo.path, ['remote', 'set-url', 'gitea', 'https://example.com/fork/other.git'])
    const reassigned = await read()
    const unmerged = { headInDefaultBranch: false, aheadOfDefault: 1 }
    expect([ambiguous, reassigned]).toEqual([unmerged, unmerged])

    const guard = guardCleanupHead(
      await captureAcceptedCheckoutGuard(worktree.path),
      worktree,
      landed?.trackedDefaultHead,
      {}
    )
    await guard.verify()
    git(worktree.path, ['checkout', '-b', 'another'])
    await expect(guard.verify()).rejects.toBeInstanceOf(CleanupHeadMismatch)
    git(worktree.path, ['checkout', 'feat/linked-pr'])
    git(worktree.path, ['commit', '--allow-empty', '-m', 'new unmerged work'])
    await expect(guard.verify()).rejects.toBeInstanceOf(CleanupHeadMismatch)
  })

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
    expect(after?.mergedReview).toEqual({
      number: 2219,
      provider: 'github',
      containsHead: true,
      headOid
    })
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

  it('protects clean pushed inactive human workspaces with open or draft reviews from auto-deletion while allowing merged, closed, or suppressed reviews', async () => {
    const { repo, worktree, headOid } = createRepoWithFeatureWorktree()
    // Mark HEAD as pushed to a remote ref so only open-pr can protect it from inactive deletion.
    git(repo.path, ['update-ref', 'refs/remotes/origin/feat/linked-pr', headOid])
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
        hostPRCache: null,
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
          }),
        getExistingOrchestrationDb: () => null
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

  it('refreshes a stale branch-matched open PR with linkedPR: null so automatic merged cleanup does not wedge', async () => {
    const { repo, worktree, headOid } = createRepoWithFeatureWorktree()
    const unlinkedWorktree: Worktree = { ...worktree, linkedPR: null }
    const now = Date.now()
    let cache: PersistedState['githubCache'] = {
      pr: {
        // Stale branch-matched open PR (e.g. opened via `gh pr create` without setting linkedPR).
        'repo-1::feat/linked-pr': {
          data: makePR({ number: 2219, state: 'open', headSha: headOid }),
          fetchedAt: 0
        }
      },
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
              linkedPR: null,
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
    const getRepoPRForBranch = vi.fn((): Promise<PRSnapshotReply> =>
      Promise.resolve({
        kind: 'found',
        pr: makePR({ number: 2219, state: 'merged', headSha: headOid }),
        fetchedAt: now
      })
    )
    const runtimeStub = {
      hostPRCache: null,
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
        }),
      listHostPRCacheWorktrees: () =>
        Promise.resolve({ worktrees: [unlinkedWorktree], repos: [repo] }),
      getRepoPRForBranch,
      getExistingOrchestrationDb: () => null
    }
    const rules = { ...getDefaultWorkspaceCleanupRules(), merged: { enabled: true } }
    const workspaces = await collectWorkspaceCleanupWorkspaces({
      store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements the runtime members read by collectWorkspaceCleanupWorkspaces.
      runtime: runtimeStub as unknown as OrcaRuntimeService,
      globalRules: rules,
      now,
      readPairedFolderChildren: () => Promise.resolve({ complete: true, children: [] })
    })
    expect(getRepoPRForBranch).toHaveBeenCalledTimes(1)
    expect(getRepoPRForBranch).toHaveBeenCalledWith(
      repo.id,
      worktree.branch,
      2219,
      null,
      false,
      headOid,
      'visible',
      undefined,
      undefined,
      undefined,
      false,
      false,
      'https://github.com/o/r/pull/2219'
    )
    expect(workspaces).toHaveLength(1)
    expect(workspaces[0]!.input.blockers).not.toContain('open-pr')
    expect(workspaces[0]!.input.reasons).toContain('merged')
    expect(
      evaluateWorkspaceCleanup(
        { ...workspaces[0]!.input, lastActivityAt: 0 },
        workspaces[0]!.policy,
        now
      )
    ).toEqual({ action: 'delete', reason: 'merged' })
  })
})
