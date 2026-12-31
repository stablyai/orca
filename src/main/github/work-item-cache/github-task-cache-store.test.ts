import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseTaskQuery } from '#shared/work-items/task-query'
import type { MainWorkItem } from '../client/map/work-item-field-coercion'
import { canServeIssueQueryFromCache, filterAndRankCachedIssues } from './github-task-cache-filter'
import { buildGitHubTaskCacheAccountScope } from './github-task-cache-scope'
import { GitHubTaskCacheStore } from './github-task-cache-store'

const tempDirs: string[] = []

async function createCachePath(filename = 'github-tasks-cache-v1.json'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-gh-task-cache-'))
  tempDirs.push(dir)
  return join(dir, filename)
}

function makeIssue(
  number: number,
  overrides: Partial<MainWorkItem> & { title?: string } = {}
): MainWorkItem {
  return {
    id: `issue:${number}`,
    type: 'issue',
    number,
    title: overrides.title ?? `Issue #${number}`,
    state: overrides.state ?? 'open',
    url: overrides.url ?? `https://github.com/acme/app/issues/${number}`,
    labels: overrides.labels ?? [],
    updatedAt: overrides.updatedAt ?? '2026-12-30T10:00:00Z',
    createdAt: overrides.createdAt ?? '2026-12-29T10:00:00Z',
    author: overrides.author ?? 'alice',
    ...(overrides.assignees ? { assignees: overrides.assignees } : {}),
    ...(overrides.labelColors ? { labelColors: overrides.labelColors } : {}),
    ...(overrides.commentCount !== undefined ? { commentCount: overrides.commentCount } : {})
  }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

describe('GitHubTaskCacheStore persistent async local cache', () => {
  it('saves and reloads cached issues across store restarts', async () => {
    const filePath = await createCachePath()
    let clock = 1_700_000_000_000
    const scope = buildGitHubTaskCacheAccountScope({
      host: 'github.com',
      ghAccount: { host: 'github.com', user: 'alice' }
    })
    const ownerRepo = { owner: 'acme', repo: 'web', host: 'github.com' }

    const writer = new GitHubTaskCacheStore({ filePath, ttlMs: 60_000, now: () => clock })
    await writer.write(
      { accountScope: scope, ownerRepo, state: 'open' },
      [
        makeIssue(42, { title: 'Fix OAuth token refresh', labels: ['bug', 'auth'] }),
        makeIssue(17, { title: 'Improve task search latency', labels: ['perf'] })
      ],
      { complete: true, persistImmediately: true }
    )

    // Simulate an Orca restart with a brand-new store instance pointing at the same file.
    clock += 5_000
    const reader = new GitHubTaskCacheStore({ filePath, ttlMs: 60_000, now: () => clock })
    const hit = await reader.read({ accountScope: scope, ownerRepo, state: 'open' })

    expect(hit.status).toBe('fresh')
    if (hit.status === 'fresh') {
      expect(hit.entry.complete).toBe(true)
      expect(hit.entry.fetchedAt).toBe(1_700_000_000_000)
      expect(hit.entry.items.map((item) => item.number)).toEqual([42, 17])
      expect(hit.entry.items[0]?.labels).toEqual(['bug', 'auth'])
    }
  })

  it('expires entries past TTL, supports stale-while-revalidate, and honors forceRefresh bypass', async () => {
    const filePath = await createCachePath()
    let clock = 1_700_000_000_000
    const scope = buildGitHubTaskCacheAccountScope({ host: 'github.com' })
    const ownerRepo = { owner: 'acme', repo: 'api', host: 'github.com' }
    const store = new GitHubTaskCacheStore({
      filePath,
      ttlMs: 10_000,
      staleWhileRevalidateMs: 30_000,
      now: () => clock
    })

    await store.write({ accountScope: scope, ownerRepo, state: 'open' }, [makeIssue(1)], {
      complete: true,
      persistImmediately: true
    })

    // Fresh hit inside TTL, but forceRefresh bypasses it.
    clock += 5_000
    expect((await store.read({ accountScope: scope, ownerRepo, state: 'open' })).status).toBe(
      'fresh'
    )
    expect(
      await store.read({ accountScope: scope, ownerRepo, state: 'open' }, { forceRefresh: true })
    ).toEqual({ status: 'miss', reason: 'bypass' })

    // Past TTL: miss when allowStale is false, stale hit when allowStale is true.
    clock += 10_000
    expect(await store.read({ accountScope: scope, ownerRepo, state: 'open' })).toEqual({
      status: 'miss',
      reason: 'expired'
    })
    const swr = await store.read(
      { accountScope: scope, ownerRepo, state: 'open' },
      { allowStale: true }
    )
    expect(swr.status).toBe('stale')

    // Past TTL + SWR window: expired miss even with allowStale.
    clock += 35_000
    expect(
      await store.read({ accountScope: scope, ownerRepo, state: 'open' }, { allowStale: true })
    ).toEqual({ status: 'miss', reason: 'expired' })
  })

  it('isolates cached private issues across accounts, tokens, and hosts without storing raw tokens', async () => {
    const filePath = await createCachePath()
    const store = new GitHubTaskCacheStore({ filePath, ttlMs: 60_000 })
    const ownerRepo = { owner: 'secret-org', repo: 'private-repo', host: 'github.com' }
    const enterpriseRepo = { owner: 'secret-org', repo: 'private-repo', host: 'ghe.corp.internal' }

    const accountA = buildGitHubTaskCacheAccountScope({
      host: 'github.com',
      ghAccount: { host: 'github.com', user: 'alice' }
    })
    const accountB = buildGitHubTaskCacheAccountScope({
      host: 'github.com',
      ghAccount: { host: 'github.com', user: 'bob' }
    })
    const tokenScopeA = buildGitHubTaskCacheAccountScope({
      host: 'github.com',
      env: { GH_TOKEN: 'ghp_super_secret_token_alpha' }
    })
    const tokenScopeB = buildGitHubTaskCacheAccountScope({
      host: 'github.com',
      env: { GH_TOKEN: 'ghp_super_secret_token_beta' }
    })
    const gheScope = buildGitHubTaskCacheAccountScope({
      host: 'ghe.corp.internal',
      ghAccount: { host: 'ghe.corp.internal', user: 'alice' }
    })

    await store.write(
      { accountScope: accountA, ownerRepo, state: 'open' },
      [makeIssue(99, { title: 'Alice private issue' })],
      { complete: true, persistImmediately: true }
    )
    await store.write(
      { accountScope: tokenScopeA, ownerRepo, state: 'open' },
      [makeIssue(100, { title: 'Token A private issue' })],
      { complete: true, persistImmediately: true }
    )

    expect(await store.read({ accountScope: accountB, ownerRepo, state: 'open' })).toEqual({
      status: 'miss',
      reason: 'absent'
    })
    expect(await store.read({ accountScope: tokenScopeB, ownerRepo, state: 'open' })).toEqual({
      status: 'miss',
      reason: 'absent'
    })
    expect(
      await store.read({ accountScope: gheScope, ownerRepo: enterpriseRepo, state: 'open' })
    ).toEqual({ status: 'miss', reason: 'absent' })

    const rawDiskText = await readFile(filePath, 'utf8')
    expect(rawDiskText).not.toContain('ghp_super_secret_token_alpha')
    expect(rawDiskText).not.toContain('ghp_super_secret_token_beta')
  })

  it('recovers gracefully from corrupt or unsupported-version cache files without throwing', async () => {
    const filePath = await createCachePath()
    const scope = buildGitHubTaskCacheAccountScope({ host: 'github.com' })
    const ownerRepo = { owner: 'acme', repo: 'broken', host: 'github.com' }

    await writeFile(filePath, '{corrupted json truncated', 'utf8')
    const corruptReader = new GitHubTaskCacheStore({ filePath })
    expect(await corruptReader.read({ accountScope: scope, ownerRepo, state: 'open' })).toEqual({
      status: 'miss',
      reason: 'absent'
    })

    // Writing after corrupt load heals the file cleanly.
    await corruptReader.write(
      { accountScope: scope, ownerRepo, state: 'open' },
      [makeIssue(7, { title: 'Recovered issue' })],
      { complete: true, persistImmediately: true }
    )
    const healed = new GitHubTaskCacheStore({ filePath })
    const hit = await healed.read({ accountScope: scope, ownerRepo, state: 'open' })
    expect(hit.status).toBe('fresh')

    // Wrong schema version is also treated as a clean cache miss.
    await writeFile(filePath, JSON.stringify({ version: 999, entries: {} }), 'utf8')
    const versionMismatch = new GitHubTaskCacheStore({ filePath })
    expect(await versionMismatch.read({ accountScope: scope, ownerRepo, state: 'open' })).toEqual({
      status: 'miss',
      reason: 'absent'
    })
  })

  it('enforces per-repo, max-entries, and max-total-issues eviction caps by oldest fetchedAt', async () => {
    const filePath = await createCachePath()
    let clock = 1_700_000_000_000
    const scope = buildGitHubTaskCacheAccountScope({ host: 'github.com' })
    const store = new GitHubTaskCacheStore({
      filePath,
      ttlMs: 600_000,
      maxEntries: 2,
      maxIssuesPerEntry: 3,
      maxTotalIssues: 5,
      now: () => clock
    })

    await store.write(
      { accountScope: scope, ownerRepo: { owner: 'acme', repo: 'oldest' }, state: 'open' },
      [makeIssue(1), makeIssue(2), makeIssue(3), makeIssue(4)],
      { complete: true, persistImmediately: true }
    )
    // Per-entry cap trims to the newest 3 issues.
    const oldestHit = await store.read({
      accountScope: scope,
      ownerRepo: { owner: 'acme', repo: 'oldest' },
      state: 'open'
    })
    expect(oldestHit.status).toBe('fresh')
    if (oldestHit.status === 'fresh') {
      expect(oldestHit.entry.items.map((item) => item.number)).toEqual([4, 3, 2])
    }

    clock += 1_000
    await store.write(
      { accountScope: scope, ownerRepo: { owner: 'acme', repo: 'middle' }, state: 'open' },
      [makeIssue(10), makeIssue(11)],
      { complete: true, persistImmediately: true }
    )
    clock += 1_000
    await store.write(
      { accountScope: scope, ownerRepo: { owner: 'acme', repo: 'newest' }, state: 'open' },
      [makeIssue(20), makeIssue(21), makeIssue(22)],
      { complete: true, persistImmediately: true }
    )

    // Oldest repo was evicted to stay within maxEntries=2 and maxTotalIssues=5.
    expect(
      await store.read({
        accountScope: scope,
        ownerRepo: { owner: 'acme', repo: 'oldest' },
        state: 'open'
      })
    ).toEqual({ status: 'miss', reason: 'absent' })
    expect(
      (
        await store.read({
          accountScope: scope,
          ownerRepo: { owner: 'acme', repo: 'middle' },
          state: 'open'
        })
      ).status
    ).toBe('fresh')
    expect(
      (
        await store.read({
          accountScope: scope,
          ownerRepo: { owner: 'acme', repo: 'newest' },
          state: 'open'
        })
      ).status
    ).toBe('fresh')
  })

  it('serves open and closed queries from a complete state=all cached snapshot', async () => {
    const filePath = await createCachePath()
    const scope = buildGitHubTaskCacheAccountScope({ host: 'github.com' })
    const ownerRepo = { owner: 'acme', repo: 'mono', host: 'github.com' }
    const store = new GitHubTaskCacheStore({ filePath, ttlMs: 60_000 })

    await store.write(
      { accountScope: scope, ownerRepo, state: 'all' },
      [
        makeIssue(5, { state: 'open', title: 'Open task' }),
        makeIssue(4, { state: 'closed', title: 'Closed task' })
      ],
      { complete: true, persistImmediately: true }
    )

    const openHit = await store.read({ accountScope: scope, ownerRepo, state: 'open' })
    const closedHit = await store.read({ accountScope: scope, ownerRepo, state: 'closed' })
    expect(openHit.status).toBe('fresh')
    expect(closedHit.status).toBe('fresh')
  })
})

describe('local fuzzy and structured filtering over cached GitHub issues', () => {
  const issues: MainWorkItem[] = [
    makeIssue(101, {
      title: 'Add persistent cache for GitHub tasks',
      state: 'open',
      labels: ['enhancement', 'performance'],
      author: 'remyleone',
      assignees: [{ login: 'octocat', name: 'Octo Cat', avatarUrl: '' }]
    }),
    makeIssue(102, {
      title: 'Fix terminal scroll regression on Windows',
      state: 'open',
      labels: ['bug', 'windows'],
      author: 'alice'
    }),
    makeIssue(103, {
      title: 'Cache invalidation bug in sidebar PR badges',
      state: 'closed',
      labels: ['bug'],
      author: 'bob'
    })
  ]

  it('ranks exact issue number, substring matches, and fuzzy subsequence matches cleanly', () => {
    const byNumber = filterAndRankCachedIssues(issues, parseTaskQuery('is:issue #102'))
    expect(byNumber.map((item) => item.number)).toEqual([102])

    const bySubstring = filterAndRankCachedIssues(issues, parseTaskQuery('is:issue is:open cache'))
    expect(bySubstring.map((item) => item.number)).toEqual([101])

    // Fuzzy subsequence match: "gh tsk cch" matches "Add persistent cache for GitHub tasks"
    const byFuzzy = filterAndRankCachedIssues(issues, parseTaskQuery('is:issue is:open ghtsk'))
    expect(byFuzzy.map((item) => item.number)).toEqual([101])

    const byLabelAndAuthor = filterAndRankCachedIssues(
      issues,
      parseTaskQuery('is:issue is:open label:performance author:remyleone assignee:octocat')
    )
    expect(byLabelAndAuthor.map((item) => item.number)).toEqual([101])

    const closedOnly = filterAndRankCachedIssues(issues, parseTaskQuery('is:issue is:closed cache'))
    expect(closedOnly.map((item) => item.number)).toEqual([103])
  })

  it('defers @me and complex GitHub boolean/qualifier queries to live GitHub search', () => {
    expect(canServeIssueQueryFromCache(parseTaskQuery('is:issue is:open oauth bug'))).toBe(true)
    expect(canServeIssueQueryFromCache(parseTaskQuery('is:issue label:perf cache'))).toBe(true)
    expect(canServeIssueQueryFromCache(parseTaskQuery('is:issue assignee:@me'))).toBe(false)
    expect(canServeIssueQueryFromCache(parseTaskQuery('is:issue author:@me'))).toBe(false)
    expect(canServeIssueQueryFromCache(parseTaskQuery('is:issue (bug OR crash)'))).toBe(false)
    expect(canServeIssueQueryFromCache(parseTaskQuery('is:issue milestone:v2'))).toBe(false)
    expect(canServeIssueQueryFromCache(parseTaskQuery('is:pr is:open'))).toBe(false)
  })
})
