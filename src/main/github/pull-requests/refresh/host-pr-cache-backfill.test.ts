import { describe, expect, it, vi } from 'vitest'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { PRInfo } from '../../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { readWorkspaceReviewPR } from '../../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import {
  createHostPRCache,
  HOST_PR_BACKFILL_TTL_MS,
  type HostPRBackfillWorktree
} from './host-pr-cache-backfill'

const repo: Repo = {
  id: 'repo-1',
  path: '/home/me/repo',
  displayName: 'repo',
  badgeColor: '#000',
  addedAt: 0
}

function worktree(
  branch: string,
  linkedPR: number | null,
  extra: Partial<HostPRBackfillWorktree> = {}
): HostPRBackfillWorktree {
  return {
    id: `repo-1::/home/me/${branch}`,
    repoId: 'repo-1',
    branch: `refs/heads/${branch}`,
    head: `${branch}-head`,
    linkedPR,
    isMainWorktree: false,
    ...extra
  }
}

function pr(state: PRInfo['state']): PRInfo {
  return {
    number: 7,
    title: 't',
    state,
    url: 'u',
    checksStatus: 'success',
    updatedAt: '',
    mergeable: 'UNKNOWN'
  }
}

function setup(
  worktrees: HostPRBackfillWorktree[],
  initial: PersistedState['githubCache']['pr'] = {}
) {
  let cache: PersistedState['githubCache'] = { pr: initial, issue: {} }
  const time = 10_000_000
  const store = {
    getGitHubCache: () => cache,
    setGitHubCache: (next: PersistedState['githubCache']) => {
      cache = next
    }
  }
  const hostCache = createHostPRCache({
    store,
    listWorktrees: async () => ({ worktrees, repos: [repo] }),
    // The served read records its own reply, as getRepoPRForBranch does on orcad.
    readPR: vi.fn(async (target: Repo, branch: string) => {
      hostCache.record(target, branch, { kind: 'found', pr: pr('merged'), fetchedAt: time })
    }),
    now: () => time
  })
  return { hostCache, cache: () => cache.pr }
}

describe('host PR cache backfill', () => {
  it('reads only linked worktrees whose entry is missing or stale, then serves the merged state', async () => {
    const linked = worktree('feature', 7)
    const rows = [linked, worktree('unlinked', null), worktree('main', 3, { isMainWorktree: true })]
    const { hostCache, cache } = setup(rows)
    await hostCache.backfill({ wait: true })
    expect(Object.keys(cache())).toEqual(['repo-1::feature'])
    expect(readWorkspaceReviewPR(linked, repo, cache())?.state).toBe('merged')
  })

  it('skips merged and fresh entries and retries an attempt only after the TTL', async () => {
    const readPR = vi.fn(async () => undefined)
    let time = 1_000_000
    const prCache = {
      'repo-1::done': { data: pr('merged'), fetchedAt: 0 },
      'repo-1::fresh': { data: pr('open'), fetchedAt: time - 1 }
    }
    const store = {
      getGitHubCache: () => ({ pr: prCache, issue: {} }),
      setGitHubCache: vi.fn()
    }
    const hostCache = createHostPRCache({
      store,
      listWorktrees: async () => ({
        worktrees: [worktree('done', 7), worktree('fresh', 7), worktree('stale', 7)],
        repos: [repo]
      }),
      readPR,
      now: () => time
    })
    await hostCache.backfill({ wait: true })
    await hostCache.backfill({ wait: true })
    expect(readPR).toHaveBeenCalledTimes(1)
    expect(readPR).toHaveBeenCalledWith(repo, 'refs/heads/stale', 7, 'stale-head', undefined)
    time += HOST_PR_BACKFILL_TTL_MS
    await hostCache.backfill({ wait: true })
    expect(readPR).toHaveBeenCalledTimes(3)
  })

  it('throttles unawaited runs so a repeated worktree.ps adds no work', async () => {
    const listWorktrees = vi.fn(async () => ({ worktrees: [], repos: [repo] }))
    const hostCache = createHostPRCache({
      store: { getGitHubCache: () => ({ pr: {}, issue: {} }), setGitHubCache: vi.fn() },
      listWorktrees,
      readPR: vi.fn(),
      now: () => 5
    })
    await hostCache.backfill()
    await hostCache.backfill()
    expect(listWorktrees).toHaveBeenCalledTimes(1)
  })

  it('counts an unchanged answer from any read as checked, without rewriting the entry', async () => {
    let time = 1_000_000
    const prCache = { 'repo-1::feature': { data: pr('open'), fetchedAt: 0 } }
    const setGitHubCache = vi.fn()
    const readPR = vi.fn(async () => undefined)
    const hostCache = createHostPRCache({
      store: { getGitHubCache: () => ({ pr: prCache, issue: {} }), setGitHubCache },
      listWorktrees: async () => ({ worktrees: [worktree('feature', 7)], repos: [repo] }),
      readPR,
      now: () => time
    })
    // A desktop client's read returns the same open PR long after the stored fetchedAt.
    hostCache.record(repo, 'feature', { kind: 'found', pr: pr('open'), fetchedAt: time })
    await hostCache.backfill({ wait: true })
    expect(setGitHubCache).not.toHaveBeenCalled()
    expect(readPR).not.toHaveBeenCalled()
    time += HOST_PR_BACKFILL_TTL_MS
    await hostCache.backfill({ wait: true })
    expect(readPR).toHaveBeenCalledTimes(1)
  })

  it('never fails the caller when listing worktrees fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const hostCache = createHostPRCache({
      store: { getGitHubCache: () => ({ pr: {}, issue: {} }), setGitHubCache: vi.fn() },
      listWorktrees: async () => {
        throw new Error('listing failed')
      },
      readPR: vi.fn()
    })
    await expect(hostCache.backfill({ wait: true })).resolves.toBeUndefined()
    await expect(hostCache.backfill()).resolves.toBeUndefined()
    warn.mockRestore()
  })

  it('starts no queued read after the caller cancels', async () => {
    const controller = new AbortController()
    const readPR = vi.fn(async () => {
      controller.abort()
    })
    const hostCache = createHostPRCache({
      store: { getGitHubCache: () => ({ pr: {}, issue: {} }), setGitHubCache: vi.fn() },
      listWorktrees: async () => ({
        worktrees: ['a', 'b', 'c', 'd'].map((branch) => worktree(branch, 7)),
        repos: [repo]
      }),
      readPR
    })
    await hostCache.backfill({ wait: true, signal: controller.signal })
    // The first read cancels synchronously, so neither worker starts another.
    expect(readPR).toHaveBeenCalledTimes(1)
  })

  it('refreshes a recent stale null entry or mismatched merged PR for a linked PR, then throttles repeats', async () => {
    let time = 1_000_000
    let cache: PersistedState['githubCache'] = {
      pr: {
        // Stale "no PR" written within the 5-minute TTL before PR #42 was linked.
        'repo-1::stale-null': { data: null, fetchedAt: time - 1_000 },
        // Old merged PR #7 cached on the branch, while the workspace is now linked to PR #42.
        'repo-1::relinked': { data: pr('merged'), fetchedAt: time - 1_000 }
      },
      issue: {}
    }
    const store = {
      getGitHubCache: () => cache,
      setGitHubCache: (next: PersistedState['githubCache']) => {
        cache = next
      }
    }
    const readPR = vi.fn(async (target: Repo, branch: string, linkedPR: number) => {
      if (branch === 'refs/heads/stale-null') {
        hostCache.record(
          target,
          branch,
          { kind: 'found', pr: { ...pr('merged'), number: linkedPR }, fetchedAt: time },
          { linkedPRNumber: linkedPR }
        )
      } else {
        hostCache.record(
          target,
          branch,
          { kind: 'found', pr: { ...pr('open'), number: linkedPR }, fetchedAt: time },
          { linkedPRNumber: linkedPR }
        )
      }
    })
    const staleNull = worktree('stale-null', 42)
    const relinked = worktree('relinked', 42)
    // Before backfill, cached PR #7 must not speak for a workspace linked to PR #42.
    expect(readWorkspaceReviewPR(relinked, repo, cache.pr)).toBeNull()

    const hostCache = createHostPRCache({
      store,
      listWorktrees: async () => ({ worktrees: [staleNull, relinked], repos: [repo] }),
      readPR,
      now: () => time
    })
    await hostCache.backfill({ wait: true })
    expect(readPR).toHaveBeenCalledTimes(2)
    expect(readWorkspaceReviewPR(staleNull, repo, cache.pr)?.state).toBe('merged')
    expect(readWorkspaceReviewPR(relinked, repo, cache.pr)).toMatchObject({
      number: 42,
      state: 'open'
    })

    // Repeated scan within TTL throttles both (merged is final; open #42 is fresh).
    await hostCache.backfill({ wait: true })
    expect(readPR).toHaveBeenCalledTimes(2)
  })

  it('skips folder, non-catalog-host, and bare worktrees and forwards linkedPRUrl', async () => {
    const folderRepo: Repo = { ...repo, id: 'folder-1', kind: 'folder' }
    const sshRepo: Repo = { ...repo, id: 'ssh-1', connectionId: 'conn-1' }
    const readPR = vi.fn(async () => undefined)
    const forkWorktree = worktree('fork-branch', 99, {
      linkedItems: [
        {
          provider: 'github',
          type: 'pr',
          number: 99,
          url: 'https://github.com/upstream/app/pull/99'
        }
      ]
    })
    const hostCache = createHostPRCache({
      store: { getGitHubCache: () => ({ pr: {}, issue: {} }), setGitHubCache: vi.fn() },
      listWorktrees: async () => ({
        worktrees: [
          worktree('folder-b', 1, { id: 'folder-1::/f', repoId: 'folder-1' }),
          worktree('ssh-b', 2, { id: 'ssh-1::/s', repoId: 'ssh-1' }),
          worktree('bare-b', 3, { isBare: true }),
          forkWorktree
        ],
        repos: [folderRepo, sshRepo, repo]
      }),
      readPR
    })
    await hostCache.backfill({ wait: true })
    expect(readPR).toHaveBeenCalledTimes(1)
    expect(readPR).toHaveBeenCalledWith(
      repo,
      'refs/heads/fork-branch',
      99,
      'fork-branch-head',
      undefined,
      'https://github.com/upstream/app/pull/99'
    )
  })

  it('reads at most 16 targets per run, 2 at a time', async () => {
    let running = 0
    let peak = 0
    const readPR = vi.fn(async () => {
      running += 1
      peak = Math.max(peak, running)
      await Promise.resolve()
      running -= 1
    })
    const hostCache = createHostPRCache({
      store: { getGitHubCache: () => ({ pr: {}, issue: {} }), setGitHubCache: vi.fn() },
      listWorktrees: async () => ({
        worktrees: Array.from({ length: 20 }, (_, index) => worktree(`b${index}`, 7)),
        repos: [repo]
      }),
      readPR
    })
    await hostCache.backfill({ wait: true })
    expect(readPR).toHaveBeenCalledTimes(16)
    expect(peak).toBe(2)
  })

  it('forwards targeted worktreeIds to listWorktrees and bounds slow/aborted selection within wait budget', async () => {
    vi.useFakeTimers()
    try {
      const listWorktrees = vi.fn(
        (_ids?: readonly string[]) =>
          new Promise<{ worktrees: readonly HostPRBackfillWorktree[]; repos: readonly Repo[] }>(
            () => undefined
          )
      )
      const hostCache = createHostPRCache({
        store: { getGitHubCache: () => ({ pr: {}, issue: {} }), setGitHubCache: vi.fn() },
        listWorktrees,
        readPR: vi.fn()
      })
      const waited = hostCache.backfill({ wait: true, worktreeIds: ['repo-1::/home/me/a'] })
      expect(listWorktrees).toHaveBeenCalledWith(['repo-1::/home/me/a'])
      await vi.advanceTimersByTimeAsync(10_000)
      await expect(waited).resolves.toBeUndefined()

      const controller = new AbortController()
      const cancelled = hostCache.backfill({ wait: true, signal: controller.signal })
      controller.abort()
      await expect(cancelled).resolves.toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('rechecks admission on dequeue so overlapping broad and targeted runs do not duplicate a queued target', async () => {
    const releases = new Map<string, () => void>()
    const started: string[] = []
    const readPR = vi.fn(
      (_repo: Repo, branch: string) =>
        new Promise<void>((resolve) => {
          started.push(branch)
          releases.set(branch, resolve)
        })
    )
    const rows = [worktree('a', 1), worktree('b', 2), worktree('c', 3)]
    const hostCache = createHostPRCache({
      store: { getGitHubCache: () => ({ pr: {}, issue: {} }), setGitHubCache: vi.fn() },
      listWorktrees: async () => ({ worktrees: rows, repos: [repo] }),
      readPR
    })

    const broad = hostCache.backfill({ wait: true })
    await Promise.resolve()
    await Promise.resolve()
    // Broad run started a and b; c is still queued.
    expect(started).toEqual(['refs/heads/a', 'refs/heads/b'])

    // Concurrent targeted run starts c while broad holds a and b.
    const targeted = hostCache.backfill({ wait: true, worktreeIds: [rows[2].id] })
    await Promise.resolve()
    await Promise.resolve()
    expect(started).toEqual(['refs/heads/a', 'refs/heads/b', 'refs/heads/c'])

    // Finish c, then a and b: broad's worker must skip c when dequeuing it.
    releases.get('refs/heads/c')?.()
    await targeted
    releases.get('refs/heads/a')?.()
    releases.get('refs/heads/b')?.()
    await broad
    expect(readPR).toHaveBeenCalledTimes(3)
    expect(started).toEqual(['refs/heads/a', 'refs/heads/b', 'refs/heads/c'])
  })

  it('refreshes stale unlinked cached open/draft PRs with pinned repository URL while skipping merged, closed, suppressed, and unpinned entries', async () => {
    const readPR = vi.fn(() => Promise.resolve())
    const prCache: PersistedState['githubCache']['pr'] = {
      'repo-1::open-cli': {
        data: {
          ...pr('open'),
          number: 11,
          url: 'https://github.com/upstream/app/pull/11/files'
        },
        fetchedAt: 0
      },
      'repo-1::draft-cli': {
        data: {
          ...pr('draft'),
          number: 12,
          url: 'https://ghe.example.com/org/app/pull/12'
        },
        fetchedAt: 0
      },
      'repo-1::unpinned-cli': {
        data: { ...pr('open'), number: 16, url: '' },
        fetchedAt: 0
      },
      'repo-1::merged-cli': {
        data: { ...pr('merged'), number: 13, url: 'https://github.com/upstream/app/pull/13' },
        fetchedAt: 0
      },
      'repo-1::closed-cli': {
        data: { ...pr('closed'), number: 14, url: 'https://github.com/upstream/app/pull/14' },
        fetchedAt: 0
      },
      'repo-1::suppressed-cli': {
        data: { ...pr('open'), number: 15, url: 'https://github.com/upstream/app/pull/15' },
        fetchedAt: 0
      }
    }
    const hostCache = createHostPRCache({
      store: { getGitHubCache: () => ({ pr: prCache, issue: {} }), setGitHubCache: vi.fn() },
      listWorktrees: () =>
        Promise.resolve({
          worktrees: [
            worktree('open-cli', null),
            worktree('draft-cli', null),
            worktree('unpinned-cli', null),
            worktree('merged-cli', null),
            worktree('closed-cli', null),
            worktree('suppressed-cli', null, { suppressedGitHubPR: 15 }),
            worktree('no-cache', null)
          ],
          repos: [repo]
        }),
      readPR,
      now: () => 1_000_000
    })
    await hostCache.backfill({ wait: true })
    expect(readPR).toHaveBeenCalledTimes(2)
    expect(readPR).toHaveBeenCalledWith(
      repo,
      'refs/heads/open-cli',
      11,
      'open-cli-head',
      undefined,
      'https://github.com/upstream/app/pull/11'
    )
    expect(readPR).toHaveBeenCalledWith(
      repo,
      'refs/heads/draft-cli',
      12,
      'draft-cli-head',
      undefined,
      'https://ghe.example.com/org/app/pull/12'
    )
  })

  it('rotates backfill targets oldest-first across passes when more than 16 open PRs exist', async () => {
    let time = 1_000_000
    const branches = Array.from({ length: 20 }, (_, i) => `b${i}`)
    const prCache: PersistedState['githubCache']['pr'] = Object.fromEntries(
      branches.map((branch, i) => [
        `repo-1::${branch}`,
        // Give b19 the oldest fetchedAt so pass 1 prioritizes it over b0..b18.
        {
          data: {
            ...pr('open'),
            number: 100 + i,
            url: `https://github.com/upstream/app/pull/${100 + i}`
          },
          fetchedAt: i === 19 ? 10 : 1_000
        }
      ])
    )
    const callsByPass: string[][] = []
    let currentPass: string[] = []
    const readPR = vi.fn((_target: Repo, branch: string) => {
      currentPass.push(branch.replace(/^refs\/heads\//, ''))
      return Promise.resolve()
    })
    const hostCache = createHostPRCache({
      store: { getGitHubCache: () => ({ pr: prCache, issue: {} }), setGitHubCache: vi.fn() },
      listWorktrees: () =>
        Promise.resolve({
          worktrees: branches.map((branch) => worktree(branch, null)),
          repos: [repo]
        }),
      readPR,
      now: () => time
    })

    currentPass = []
    await hostCache.backfill({ wait: true })
    callsByPass.push(currentPass)
    expect(callsByPass[0]).toHaveLength(16)
    expect(callsByPass[0]![0]).toBe('b19')
    const missedOnPass1 = branches.filter((b) => !callsByPass[0]!.includes(b))
    expect(missedOnPass1).toEqual(['b15', 'b16', 'b17', 'b18'])

    // Past TTL (e.g. next hourly pass): untouched entries must lead the batch instead of starving.
    time += HOST_PR_BACKFILL_TTL_MS * 12
    currentPass = []
    await hostCache.backfill({ wait: true })
    callsByPass.push(currentPass)
    expect(callsByPass[1]).toHaveLength(16)
    expect(callsByPass[1]!.slice(0, 4)).toEqual(['b15', 'b16', 'b17', 'b18'])
  })
})
