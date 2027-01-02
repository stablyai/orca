import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT } from '#shared/workspace-cleanup/workspace-cleanup'
import type { Worktree } from '#shared/worktree/types'
import { countIo } from '#shared/testing/operation-count.test-support'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import type { BotAutomationIndex } from './scan/workspace-cleanup-bot-automation-index'
import type {
  WorkspaceCleanupLocalGitEvidence,
  WorkspaceCleanupRefGitEvidence
} from './scan/workspace-cleanup-git-evidence'
import { WorkspaceCleanupGitEvidenceReuse } from './scan/workspace-cleanup-git-evidence-reuse'
import {
  createWorkspaceCleanupRepoRefs,
  type WorkspaceCleanupRepoRefs
} from './scan/workspace-cleanup-merge-evidence'
import type * as RemoteRefsModule from './scan/workspace-cleanup-remote-refs'
import { getTargetWorktreeIdsByRepo } from './scan/workspace-cleanup-scan-targets'
import type * as WorktreeListingModule from './scan/workspace-cleanup-worktree-listing'
import { scanCleanupTargets } from './workspace-cleanup-target-scan'

const probes = vi.hoisted(() => ({
  remoteRefReads: 0,
  repoDiscoveries: 0
}))

vi.mock('./scan/workspace-cleanup-remote-refs', async (importOriginal) => {
  const actual = await importOriginal<typeof RemoteRefsModule>()
  return {
    ...actual,
    readWorkspaceCleanupRemoteRefs: (
      ...args: Parameters<(typeof RemoteRefsModule)['readWorkspaceCleanupRemoteRefs']>
    ) => {
      probes.remoteRefReads += 1
      return actual.readWorkspaceCleanupRemoteRefs(...args)
    }
  }
})

vi.mock('./scan/workspace-cleanup-worktree-listing', async (importOriginal) => {
  const actual = await importOriginal<typeof WorktreeListingModule>()
  return {
    ...actual,
    discoverWorkspaceCleanupRepo: (
      ...args: Parameters<(typeof WorktreeListingModule)['discoverWorkspaceCleanupRepo']>
    ) => {
      probes.repoDiscoveries += 1
      return actual.discoverWorkspaceCleanupRepo(...args)
    }
  }
})

installRealWorkerThreadChildProcesses()

const NOW = 1_800_000_000_000
const tempDirs: string[] = []

afterEach(() => {
  probes.remoteRefReads = 0
  probes.repoDiscoveries = 0
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
})

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid'
    }
  }).trim()
}

function commit(cwd: string, file: string): string {
  writeFileSync(join(cwd, file), `${file}\n`)
  git(cwd, ['add', file])
  git(cwd, ['commit', '-m', file])
  return git(cwd, ['rev-parse', 'HEAD'])
}

function createRepoWithTwoWorktrees(): {
  repo: Repo
  first: Worktree
  second: Worktree
} {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-target-perf-')))
  tempDirs.push(root)
  const repoPath = join(root, 'repo')
  const firstPath = join(root, 'wt-first')
  const secondPath = join(root, 'wt-second')
  execFileSync('git', ['init', '-b', 'main', repoPath])
  commit(repoPath, 'base.txt')
  git(repoPath, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  git(repoPath, ['worktree', 'add', '-b', 'feat-first', firstPath, 'main'])
  git(repoPath, ['worktree', 'add', '-b', 'feat-second', secondPath, 'main'])
  const firstHead = commit(firstPath, 'first.txt')
  const secondHead = commit(secondPath, 'second.txt')
  const listedPaths = git(repoPath, ['worktree', 'list', '--porcelain'])
    .split(/\r?\n/)
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length))
  const listedFirstPath = listedPaths.find((p) => p.endsWith('/wt-first')) ?? firstPath
  const listedSecondPath = listedPaths.find((p) => p.endsWith('/wt-second')) ?? secondPath
  const repo: Repo = {
    id: 'perf-repo',
    path: repoPath,
    displayName: 'perf-repo',
    badgeColor: '',
    addedAt: 0
  }
  const makeWorktree = (path: string, branch: string, head: string): Worktree => ({
    id: `${repo.id}::${path}`,
    repoId: repo.id,
    path,
    head,
    branch,
    baseRef: 'origin/main',
    isBare: false,
    isMainWorktree: false,
    displayName: branch,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  })
  return {
    repo,
    first: makeWorktree(listedFirstPath, 'refs/heads/feat-first', firstHead),
    second: makeWorktree(listedSecondPath, 'refs/heads/feat-second', secondHead)
  }
}

const localEvidence: WorkspaceCleanupLocalGitEvidence = {
  clean: true,
  upstreamAhead: null,
  upstreamBehind: null,
  checkedAt: NOW,
  dirtyFileCount: 0,
  atRiskLocalFiles: { count: 0, samplePaths: [], complete: true }
}

const emptyAutomationIndex: BotAutomationIndex = {
  status: 'ok',
  automationsById: new Map(),
  getRun: () => undefined,
  readRun: () => ({ status: 'ok', run: undefined }),
  recurringTargetWorktreeIds: new Set()
}

describe('workspace cleanup target scan and evidence reuse probe bounds', () => {
  // Guards single-pass cleanup runner target scans: shares one repo discovery, remote-ref snapshot, and orchestration DB lookup past WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT while keeping RPC target parsing capped.
  it('scans >500 runner targets in a single pass with one repo discovery and one remote-ref snapshot', async () => {
    const { repo, first, second } = createRepoWithTwoWorktrees()
    const fillerIds = Array.from(
      { length: WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT },
      (_, i) => `${repo.id}::/missing/filler-${i}`
    )
    const allIds = [first.id, ...fillerIds, second.id]

    // Default RPC target parsing still enforces the 500-target batch cap.
    expect(getTargetWorktreeIdsByRepo({ worktreeIds: allIds }).get(repo.id)?.size).toBe(500)

    const getExistingOrchestrationDb = vi.fn(() => null)
    const store = partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => [repo],
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getRepoForHost: (id) => (id === repo.id ? repo : undefined),
      getWorktreeMeta: () => undefined,
      getWorktreeMetaForHost: () => undefined,
      getAllWorktreeMeta: () => ({}),
      getSettings: () => ({}),
      getGitHubCache: () => ({ pr: {}, issue: {} })
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: scanCleanupTargets reads only runtime.parts.orchestration.getExistingOrchestrationDb.
    const runtime = {
      parts: {
        orchestration: { getExistingOrchestrationDb }
      }
    } as unknown as OrcaRuntimeService

    const memo = new WorkspaceCleanupGitEvidenceReuse()
    const pass = memo.beginPass({ reuse: true, now: NOW, readBudget: 2 })
    const { candidates } = await scanCleanupTargets(
      store,
      runtime,
      allIds,
      undefined,
      () => emptyAutomationIndex,
      pass,
      'reuse'
    )
    pass.commit([first.id, second.id])

    expect(candidates.has(first.id)).toBe(true)
    expect(candidates.has(second.id)).toBe(true)
    expect(probes.repoDiscoveries).toBe(1)
    expect(probes.remoteRefReads).toBe(1)
    expect(getExistingOrchestrationDb).toHaveBeenCalledTimes(1)
  })

  // Guards budgeted evidence reuse: deferred unseen rows perform zero fs/Git key reads, and fresh unchanged landed rows skip base/coordinator ref lookups.
  it('skips fs and Git key reads for deferred unseen rows and skips drift ref lookups for landed cached rows', async () => {
    const { repo, first, second } = createRepoWithTwoWorktrees()
    const landedRefs: WorkspaceCleanupRefGitEvidence = {
      merge: { headInDefaultBranch: true, aheadOfDefault: 0 },
      unpushed: null
    }
    const memo = new WorkspaceCleanupGitEvidenceReuse()

    const seedPass = memo.beginPass({ reuse: true, now: NOW, readBudget: 1 })
    await seedPass.forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo)).read(first, 'main', {
      readLocal: async () => localEvidence,
      readRefs: async () => landedRefs
    })
    seedPass.commit([first.id])

    const realRefs = createWorkspaceCleanupRepoRefs(repo)
    let defaultBaseCalls = 0
    let commitOidCalls = 0
    let remoteRefsCalls = 0
    const trackedRefs: WorkspaceCleanupRepoRefs = {
      defaultBaseRef: () => {
        defaultBaseCalls += 1
        return realRefs.defaultBaseRef()
      },
      commitOid: (ref) => {
        commitOidCalls += 1
        return realRefs.commitOid(ref)
      },
      remoteRefs: () => {
        remoteRefsCalls += 1
        return realRefs.remoteRefs()
      }
    }

    const pass2 = memo.beginPass({ reuse: true, now: NOW, readBudget: 0 })
    const repoReuse2 = pass2.forRepo(repo, {}, trackedRefs)

    const io = countIo()
    let deferredResult: unknown
    let deferredFsCount = -1
    try {
      const before = io.read()
      deferredResult = await repoReuse2.read(second, 'main', {
        readLocal: async () => localEvidence,
        readRefs: async () => landedRefs
      })
      deferredFsCount = io.delta(before).fs
    } finally {
      io.restore()
    }
    expect(deferredResult).toBe('deferred')
    expect(deferredFsCount).toBe(0)
    expect(remoteRefsCalls).toBe(0)
    expect(defaultBaseCalls).toBe(0)
    expect(commitOidCalls).toBe(0)

    const reusedResult = await repoReuse2.read(first, 'main', {
      readLocal: async () => localEvidence,
      readRefs: async () => landedRefs
    })
    pass2.commit([first.id])

    expect(reusedResult).toEqual({ local: localEvidence, refs: landedRefs })
    expect(remoteRefsCalls).toBe(1)
    expect(defaultBaseCalls).toBe(0)
    expect(commitOidCalls).toBe(0)
  })
})
