import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { Repo } from '#shared/repository/repo-types'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '#shared/workspace-cleanup/workspace-cleanup-evaluation'
import { getDefaultWorkspaceCleanupRules } from '#shared/workspace-cleanup/workspace-cleanup-policy'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import {
  createHostPRCache,
  HOST_PR_BACKFILL_TTL_MS
} from '../../github/pull-requests/refresh/host-pr-cache-backfill'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import type * as WorktreeListingModule from './scan/workspace-cleanup-worktree-listing'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RepoWorktreeRowDeps } from '../../runtime/workspaces/catalog/repo-worktree-row-resolution'
import {
  createScopedWorktreeReads,
  resolveScopedWorktreeIdRow
} from '../../runtime/workspaces/catalog/scoped-worktree-row-resolution'
import type * as WslAccessGateModule from '../../wsl/filesystem/wsl-unc-access-gate'
import { collectWorkspaceCleanupWorkspaces } from './workspace-cleanup-run-evidence'

let blockedWslPathPredicate: ((path: string) => boolean) | null = null
vi.mock('../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => {
  const actual = await importOriginal<typeof WslAccessGateModule>()
  return {
    ...actual,
    wslDistroForPath: (path: string, wslDistro?: string | null) =>
      blockedWslPathPredicate?.(path) ? 'Ubuntu' : actual.wslDistroForPath(path, wslDistro),
    blockedWslDistroForPath: async (
      path: string,
      wslDistro?: string | null,
      options?: Parameters<(typeof WslAccessGateModule)['blockedWslDistroForPath']>[2]
    ) =>
      blockedWslPathPredicate?.(path)
        ? { distro: 'Ubuntu', state: 'stopped' as const }
        : actual.blockedWslDistroForPath(path, wslDistro, options),
    wslGitDistroForPath: (path: string) =>
      blockedWslPathPredicate?.(path) ? 'Ubuntu' : actual.wslGitDistroForPath(path),
    blockedWslGitForPath: async (
      path: string,
      options?: Parameters<(typeof WslAccessGateModule)['blockedWslGitForPath']>[1]
    ) =>
      blockedWslPathPredicate?.(path)
        ? { distro: 'Ubuntu', state: 'stopped' as const }
        : actual.blockedWslGitForPath(path, options)
  }
})

vi.mock('./scan/workspace-cleanup-worktree-listing', async (importOriginal) => {
  const actual = await importOriginal<typeof WorktreeListingModule>()
  return {
    ...actual,
    discoverWorkspaceCleanupRepo: async (
      ...args: Parameters<(typeof WorktreeListingModule)['discoverWorkspaceCleanupRepo']>
    ) => {
      return actual.discoverWorkspaceCleanupRepo(...args)
    }
  }
})

installRealWorkerThreadChildProcesses()

const NOW = 1_800_000_000_000
const OLD_ACTIVITY = NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!()
  }
})

describe('bot worktree cleanup removal-recheck O(1) bounds', () => {
  // Guards STA-25018 (regression from #61200): cap stale closed-PR backfill before catalog resolution, avoid second inventory, keep owner lookup O(R).
  it('caps stale closed-PR bot backfill before catalog resolution, avoids second full inventory, and builds scoped repo-owner lookup once per batch', async () => {
    cleanups.push(() => {
      blockedWslPathPredicate = null
    })
    const REPO_COUNT = 60
    const repos: Repo[] = Array.from({ length: REPO_COUNT }, (_, i) => ({
      id: `repo-${i}`,
      path: `/tmp/r-${i}`,
      displayName: `r-${i}`,
      badgeColor: '',
      addedAt: 0
    }))
    const summaries: RuntimeWorktreePsSummary[] = []
    const prEntries: Record<string, { data: PRInfo | null; fetchedAt: number }> = {}
    const metaById = new Map<string, WorktreeMeta>()
    for (let i = 0; i < REPO_COUNT; i++) {
      const repo = repos[i]!
      const wtId = `${repo.id}::/tmp/wt-${i}`
      const branch = `bot/closed-${i}`
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies summary fields read by collectWorkspaceCleanupWorkspaces.
      summaries.push({
        workspaceKind: 'git',
        worktreeId: wtId,
        repoId: repo.id,
        path: `/tmp/wt-${i}`,
        displayName: `wt-${i}`,
        branch: `refs/heads/${branch}`,
        isMainWorktree: false,
        isPinned: false,
        isActive: false,
        isArchived: false,
        createdAt: OLD_ACTIVITY,
        lastActivityAt: OLD_ACTIVITY,
        unverifiableTerminalCount: 0,
        agents: []
      } as unknown as RuntimeWorktreePsSummary)
      // Reverse fetchedAt order so oldest-first selection must pick highest indices first.
      prEntries[`${repo.id}::${branch}`] = {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies PR fields read by backfill/holds.
        data: {
          number: 100 + i,
          state: 'closed',
          url: `https://github.com/o/r-${i}/pull/${100 + i}`,
          title: `PR ${i}`,
          checksStatus: 'success',
          updatedAt: ''
        } as PRInfo,
        fetchedAt: (REPO_COUNT - i) * 1_000
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies botOwner and linkedPR.
      metaById.set(wtId, {
        linkedPR: null,
        botOwner: { botId: 'b1', how: 'created', installationId: 'i1' }
      } as unknown as WorktreeMeta)
    }

    let cache = { pr: { ...prEntries }, issue: {} }
    let now = NOW
    const resolvedIdBatches: (readonly string[] | undefined)[] = []
    const readPR = vi.fn(async (repo: Repo, branch: string, prNum: number) => {
      hostPRCache.record(repo, branch, {
        kind: 'found',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies PR fields read by cache recording.
        pr: {
          number: prNum,
          state: 'closed',
          url: `https://github.com/o/${repo.displayName}/pull/${prNum}`,
          title: 'PR',
          checksStatus: 'success',
          updatedAt: ''
        } as PRInfo,
        fetchedAt: now
      })
    })
    const hostPRCache = createHostPRCache({
      store: {
        getGitHubCache: () => cache,
        setGitHubCache: (next) => {
          cache = next
        }
      },
      listWorktrees: async (worktreeIds) => {
        resolvedIdBatches.push(worktreeIds)
        const idSet = new Set(worktreeIds ?? [])
        return {
          repos: repos.filter((r) =>
            summaries.some((s) => s.repoId === r.id && idSet.has(s.worktreeId))
          ),
          worktrees: summaries
            .filter((s) => idSet.has(s.worktreeId))
            .map((s) => ({
              id: s.worktreeId,
              repoId: s.repoId,
              branch: s.branch,
              head: 'a'.repeat(40),
              linkedPR: null,
              isMainWorktree: false
            }))
        }
      },
      readPR,
      now: () => now
    })

    const getWorktreePs = vi.fn(
      async (_limit: number, _a: boolean, _b: boolean, scopedWorktreeId?: string) => ({
        truncated: false,
        worktrees: scopedWorktreeId
          ? summaries.filter((s) => s.worktreeId === scopedWorktreeId)
          : summaries
      })
    )
    const getExistingOrchestrationDb = vi.fn(() => null)
    const store = partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => repos,
      getGitHubCache: () => cache,
      setGitHubCache: (next) => {
        cache = next
      },
      getWorktreeMeta: (id) => metaById.get(id),
      listAutomations: () => [],
      listAutomationRuns: () => []
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies runtime methods invoked by collectWorkspaceCleanupWorkspaces.
    const runtime = {
      parts: {
        events: { clientEvents: { on: () => () => {} } },
        bots: {},
        host: {
          readStoreInstallationId: async () => 'i1'
        },
        orchestration: { getExistingOrchestrationDb },
        commands: { hostPRCache },
        overview: { getWorktreePs }
      },
      listConnectedClientSessions: () => [],
      getConnectedPairedServers: () => []
    } as unknown as OrcaRuntimeService

    const rules = {
      ...getDefaultWorkspaceCleanupRules(),
      inactive: { enabled: true, afterDays: 30, action: 'delete' as const }
    }
    await collectWorkspaceCleanupWorkspaces({
      store,
      runtime,
      globalRules: rules,
      now,
      reviewNow: () => now,
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    })

    // First batch is capped to 16 BEFORE listHostPRCacheWorktrees and picks the 16 oldest (indices 59..44).
    const botClosedBatch = resolvedIdBatches.at(-1)
    expect(botClosedBatch).toHaveLength(16)
    expect(botClosedBatch?.[0]).toBe('repo-59::/tmp/wt-59')
    expect(botClosedBatch?.[15]).toBe('repo-44::/tmp/wt-44')
    // Single full inventory and single pre-git orchestration snapshot on the full pass.
    expect(getWorktreePs).toHaveBeenCalledTimes(1)
    expect(getExistingOrchestrationDb).toHaveBeenCalledTimes(1)

    // A second pass within TTL skips the 16 already-verified PRs and rotates to the next oldest 16 (43..28).
    await collectWorkspaceCleanupWorkspaces({
      store,
      runtime,
      globalRules: rules,
      now: now + 1_000,
      reviewNow: () => now + 1_000,
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    })
    const secondBatch = resolvedIdBatches.at(-1)
    expect(secondBatch).toHaveLength(16)
    expect(secondBatch?.[0]).toBe('repo-43::/tmp/wt-43')
    expect(secondBatch?.[15]).toBe('repo-28::/tmp/wt-28')

    // After TTL expires, the oldest untouched batch (27..12) still rotates ahead of recently verified 59..28.
    now += HOST_PR_BACKFILL_TTL_MS + 10_000
    await collectWorkspaceCleanupWorkspaces({
      store,
      runtime,
      globalRules: rules,
      now,
      reviewNow: () => now,
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    })
    const thirdBatch = resolvedIdBatches.at(-1)
    expect(thirdBatch).toHaveLength(16)
    expect(thirdBatch?.[0]).toBe('repo-27::/tmp/wt-27')
    expect(thirdBatch?.[15]).toBe('repo-12::/tmp/wt-12')

    // 16 oldest stale closed-PR repos in a stopped WSL distro must not starve the 17th non-WSL repo.
    now += HOST_PR_BACKFILL_TTL_MS + 10_000
    const blockedWslPaths = new Set(repos.slice(0, 12).map((r) => r.path))
    // Add 4 older blocked WSL repos (so 16 total blocked) ahead of repo-59; repo-59 must still be admitted.
    for (const r of repos.slice(44, 48)) {
      blockedWslPaths.add(r.path)
    }
    blockedWslPathPredicate = (p) => blockedWslPaths.has(p)
    await collectWorkspaceCleanupWorkspaces({
      store,
      runtime,
      globalRules: rules,
      now,
      reviewNow: () => now,
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    })
    blockedWslPathPredicate = null
    const wslBatch = resolvedIdBatches.at(-1) ?? []
    expect(wslBatch).toHaveLength(16)
    expect(
      wslBatch.some((id) => blockedWslPaths.has(`/tmp/r-${id.slice(5, id.indexOf('::'))}`))
    ).toBe(false)

    // An in-flight PR read must still be admitted so an overlapping recheck joins it instead of skipping.
    now += HOST_PR_BACKFILL_TTL_MS + 10_000
    let markReadStarted!: () => void
    const readStarted = new Promise<void>((resolve) => {
      markReadStarted = resolve
    })
    let releaseInFlight!: () => void
    const inFlightGate = new Promise<void>((resolve) => {
      releaseInFlight = resolve
    })
    const targetId = 'repo-0::/tmp/wt-0'
    let joinedInFlight = false
    readPR.mockImplementationOnce(async (repo: Repo, branch: string, prNum: number) => {
      markReadStarted()
      await inFlightGate
      hostPRCache.record(repo, branch, {
        kind: 'found',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies PR fields read by cache recording.
        pr: {
          number: prNum,
          state: 'closed',
          url: `https://github.com/o/${repo.displayName}/pull/${prNum}`,
          title: 'PR',
          checksStatus: 'success',
          updatedAt: ''
        } as PRInfo,
        fetchedAt: now
      })
    })
    const firstFlight = hostPRCache.backfill({
      wait: true,
      worktreeIds: [targetId],
      includeClosedUnlinked: true
    })
    await readStarted
    const batchesBeforeOverlap = resolvedIdBatches.length
    const readsBeforeOverlap = readPR.mock.calls.length
    const overlapping = collectWorkspaceCleanupWorkspaces({
      store,
      runtime,
      globalRules: getDefaultWorkspaceCleanupRules(),
      worktreeId: targetId,
      now,
      reviewNow: () => now,
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    }).then((ws) => {
      joinedInFlight = true
      return ws
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(resolvedIdBatches).toHaveLength(batchesBeforeOverlap + 1)
    expect(resolvedIdBatches.at(-1)).toEqual([targetId])
    expect(joinedInFlight).toBe(false)
    releaseInFlight()
    await Promise.all([firstFlight, overlapping])
    expect(joinedInFlight).toBe(true)
    expect(readPR.mock.calls).toHaveLength(readsBeforeOverlap)

    // Scoped batch resolution must read store.getRepos() ONCE per batch (O(R)), never O(K * R).
    let getReposCalls = 0
    const scopedStore = {
      getRepos: () => {
        getReposCalls += 1
        return repos
      },
      getRepo: (id: string) => repos.find((r) => r.id === id),
      getProjects: () => [],
      getSettings: () => ({}),
      getAllWorktreeMeta: () => ({}),
      getAllWorktreeMetaForHost: () => ({}),
      getWorktreeMeta: () => undefined,
      getWorktreeMetaForHost: () => undefined,
      setWorktreeMeta: (_t: unknown, m: WorktreeMeta) => m,
      getAllWorktreeLineage: () => ({}),
      getAllWorkspaceLineage: () => ({}),
      removeWorktreeLineage: () => {}
    }
    const deps = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolver reads only the accessors above.
      store: scopedStore as unknown as RepoWorktreeRowDeps['store'],
      scanRepo: async (r: Repo) => ({
        ok: true as const,
        worktrees: [
          {
            path: `/tmp/wt-${r.id.slice(5)}`,
            head: 'a'.repeat(40),
            branch: 'b',
            isBare: false,
            isMainWorktree: false
          }
        ]
      }),
      listFolderWorkspaces: () => []
    } satisfies RepoWorktreeRowDeps
    const reads = createScopedWorktreeReads()
    const batchIds = repos.slice(0, 16).map((r, i) => `${r.id}::/tmp/wt-${i}`)
    const resolved = await Promise.all(
      batchIds.map((id) => resolveScopedWorktreeIdRow(deps, id, 'local', reads))
    )
    expect(resolved.every((row) => row !== null)).toBe(true)
    expect(getReposCalls).toBe(1)
  })
})
