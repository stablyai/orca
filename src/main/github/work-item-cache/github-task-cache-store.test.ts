import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseTaskQuery } from '#shared/work-items/task-query'
import type { MainWorkItem } from '../client/map/work-item-field-coercion'
import { canServeIssueQueryFromCache, filterAndRankCachedIssues } from './github-task-cache-filter'
import { resolveGitHubTaskCacheAccountScope } from './github-task-cache-scope'
import { tryReadCachedIssuePage } from './github-task-cache-service'
import { _setGitHubTaskCacheStoreForTests, GitHubTaskCacheStore } from './github-task-cache-store'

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
    const scope = (await resolveGitHubTaskCacheAccountScope({
      host: 'github.com',
      ghAccount: { host: 'github.com', user: 'alice' }
    }))!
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
    const scope = (await resolveGitHubTaskCacheAccountScope({
      host: 'github.com',
      ghAccount: { host: 'github.com', user: 'alice' }
    }))!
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

    const accountA = (await resolveGitHubTaskCacheAccountScope({
      host: 'github.com',
      ghAccount: { host: 'github.com', user: 'alice' }
    }))!
    const accountB = (await resolveGitHubTaskCacheAccountScope({
      host: 'github.com',
      ghAccount: { host: 'github.com', user: 'bob' }
    }))!
    const tokenScopeA = (await resolveGitHubTaskCacheAccountScope({
      host: 'github.com',
      env: { GH_TOKEN: 'ghp_super_secret_token_alpha' }
    }))!
    const tokenScopeB = (await resolveGitHubTaskCacheAccountScope({
      host: 'github.com',
      env: { GH_TOKEN: 'ghp_super_secret_token_beta' }
    }))!
    const gheScope = (await resolveGitHubTaskCacheAccountScope({
      host: 'ghe.corp.internal',
      ghAccount: { host: 'ghe.corp.internal', user: 'alice' }
    }))!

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
    const scope = (await resolveGitHubTaskCacheAccountScope({
      host: 'github.com',
      ghAccount: { host: 'github.com', user: 'alice' }
    }))!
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
    const scope = (await resolveGitHubTaskCacheAccountScope({
      host: 'github.com',
      ghAccount: { host: 'github.com', user: 'alice' }
    }))!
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
    const scope = (await resolveGitHubTaskCacheAccountScope({
      host: 'github.com',
      ghAccount: { host: 'github.com', user: 'alice' }
    }))!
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

  it('does not mark a newer partial-page write complete when replacing an older complete snapshot (r5109006626)', async () => {
    const filePath = await createCachePath()
    let clock = 1_700_000_000_000
    const ghAccount = { host: 'github.com', user: 'alice' }
    const scope = (await resolveGitHubTaskCacheAccountScope({ host: 'github.com', ghAccount }))!
    const ownerRepo = { owner: 'acme', repo: 'gaps', host: 'github.com' }
    const store = new GitHubTaskCacheStore({ filePath, ttlMs: 60_000, now: () => clock })
    _setGitHubTaskCacheStoreForTests(store)
    try {
      await store.write(
        { accountScope: scope, ownerRepo, state: 'open' },
        Array.from({ length: 10 }, (_, idx) => makeIssue(idx + 1)),
        { complete: true, persistImmediately: true }
      )
      clock += 1_000
      await store.write(
        { accountScope: scope, ownerRepo, state: 'open' },
        Array.from({ length: 10 }, (_, idx) => makeIssue(idx + 21)),
        { complete: false, persistImmediately: true }
      )

      const hit = await store.read({ accountScope: scope, ownerRepo, state: 'open' })
      expect(hit.status).toBe('fresh')
      if (hit.status === 'fresh') {
        expect(hit.entry.complete).toBe(false)
      }
      // Searching for #15 (in the missing gap between #1-10 and #21-30) must miss cache.
      const cachedSearch = await tryReadCachedIssuePage({
        context: { ownerRepo, ghAccount },
        query: parseTaskQuery('is:issue is:open #15'),
        limit: 24,
        page: 1
      })
      expect(cachedSearch).toBeNull()
    } finally {
      _setGitHubTaskCacheStoreForTests(null)
    }
  })

  it('retains up to 100 labels across disk roundtrip and misses label filters when labels are truncated (r5109006621)', async () => {
    const filePath = await createCachePath()
    const ghAccount = { host: 'github.com', user: 'alice' }
    const scope = (await resolveGitHubTaskCacheAccountScope({ host: 'github.com', ghAccount }))!
    const ownerRepo = { owner: 'acme', repo: 'many-labels', host: 'github.com' }
    const seventyFiveLabels = Array.from({ length: 75 }, (_, idx) => `lbl-${idx + 1}`)

    const writer = new GitHubTaskCacheStore({ filePath, ttlMs: 60_000 })
    await writer.write(
      { accountScope: scope, ownerRepo, state: 'open' },
      [makeIssue(1, { title: 'Labeled issue', labels: seventyFiveLabels })],
      { complete: true, persistImmediately: true }
    )

    const reader = new GitHubTaskCacheStore({ filePath, ttlMs: 60_000 })
    _setGitHubTaskCacheStoreForTests(reader)
    try {
      const hit = await reader.read({ accountScope: scope, ownerRepo, state: 'open' })
      expect(hit.status).toBe('fresh')
      if (hit.status === 'fresh') {
        expect(hit.entry.items[0]?.labels).toHaveLength(75)
        expect(hit.entry.items[0]?.labels[74]).toBe('lbl-75')
      }
      const matched = await tryReadCachedIssuePage({
        context: { ownerRepo, ghAccount },
        query: parseTaskQuery('is:issue is:open label:lbl-75'),
        limit: 24,
        page: 1
      })
      expect(matched?.map((item) => item.number)).toEqual([1])

      // Issues exceeding the 100-label cap fall back to live search for label filters.
      const tooManyLabels = Array.from({ length: 105 }, (_, idx) => `lbl-${idx + 1}`)
      await reader.write(
        { accountScope: scope, ownerRepo, state: 'open' },
        [makeIssue(2, { title: 'Overflow labels', labels: tooManyLabels })],
        { complete: true, persistImmediately: true }
      )
      const truncatedLookup = await tryReadCachedIssuePage({
        context: { ownerRepo, ghAccount },
        query: parseTaskQuery('is:issue is:open label:lbl-105'),
        limit: 24,
        page: 1
      })
      expect(truncatedLookup).toBeNull()
    } finally {
      _setGitHubTaskCacheStoreForTests(null)
    }
  })

  it('rejects late cache writes started before invalidateRepo while accepting writes started after (r5109006635)', async () => {
    const filePath = await createCachePath()
    let clock = 1_700_000_000_000
    const scope = (await resolveGitHubTaskCacheAccountScope({
      host: 'github.com',
      ghAccount: { host: 'github.com', user: 'alice' }
    }))!
    const ownerRepo = { owner: 'acme', repo: 'race', host: 'github.com' }
    const store = new GitHubTaskCacheStore({ filePath, ttlMs: 60_000, now: () => clock })

    await store.write(
      { accountScope: scope, ownerRepo, state: 'open' },
      [makeIssue(1, { title: 'Before mutation' })],
      { complete: true, fetchedAt: clock, persistImmediately: true }
    )

    // A read starts at T1, then a mutation invalidates at T2, then the T1 read completes at T3.
    const startedBeforeInvalidation = clock + 100
    clock += 200
    await store.invalidateRepo(scope, ownerRepo)
    clock += 100
    await store.write(
      { accountScope: scope, ownerRepo, state: 'open' },
      [makeIssue(1, { title: 'Stale pre-mutation snapshot' })],
      { complete: true, fetchedAt: startedBeforeInvalidation, persistImmediately: true }
    )

    expect(await store.read({ accountScope: scope, ownerRepo, state: 'open' })).toEqual({
      status: 'miss',
      reason: 'absent'
    })

    // Persisted watermark survives store restart too.
    const reloaded = new GitHubTaskCacheStore({ filePath, ttlMs: 60_000, now: () => clock })
    await reloaded.write(
      { accountScope: scope, ownerRepo, state: 'open' },
      [makeIssue(1, { title: 'Still stale after restart' })],
      { complete: true, fetchedAt: startedBeforeInvalidation, persistImmediately: true }
    )
    expect(await reloaded.read({ accountScope: scope, ownerRepo, state: 'open' })).toEqual({
      status: 'miss',
      reason: 'absent'
    })

    // A read started AFTER invalidation succeeds and populates the cache.
    clock += 50
    const startedAfterInvalidation = clock
    await reloaded.write(
      { accountScope: scope, ownerRepo, state: 'open' },
      [makeIssue(2, { title: 'Fresh post-mutation snapshot' })],
      { complete: true, fetchedAt: startedAfterInvalidation, persistImmediately: true }
    )
    const freshHit = await reloaded.read({ accountScope: scope, ownerRepo, state: 'open' })
    expect(freshHit.status).toBe('fresh')
    if (freshHit.status === 'fresh') {
      expect(freshHit.entry.items.map((item) => item.number)).toEqual([2])
    }
  })

  it('resolves unbound local gh hosts.yml active user and fails closed when identity is unavailable (r5109006614)', async () => {
    const ghDir = await mkdtemp(join(tmpdir(), 'orca-gh-scope-'))
    tempDirs.push(ghDir)
    const hostsPath = join(ghDir, 'hosts.yml')

    // Missing hosts.yml fails closed instead of sharing a default bucket.
    expect(
      await resolveGitHubTaskCacheAccountScope({
        host: 'github.com',
        env: { GH_CONFIG_DIR: ghDir }
      })
    ).toBeNull()

    await writeFile(hostsPath, 'github.com:\n  user: alice\n', 'utf8')
    const aliceScope = await resolveGitHubTaskCacheAccountScope({
      host: 'github.com',
      env: { GH_CONFIG_DIR: ghDir }
    })
    expect(aliceScope).toContain('alice')

    await writeFile(hostsPath, 'github.com:\n  user: bob\n', 'utf8')
    const bobScope = await resolveGitHubTaskCacheAccountScope({
      host: 'github.com',
      env: { GH_CONFIG_DIR: ghDir }
    })
    expect(bobScope).toContain('bob')
    expect(bobScope).not.toBe(aliceScope)

    // Unbound SSH and WSL fail closed so local hosts.yml never masquerades as remote auth.
    expect(
      await resolveGitHubTaskCacheAccountScope({
        host: 'github.com',
        connectionId: 'ssh-prod',
        env: { GH_CONFIG_DIR: ghDir }
      })
    ).toBeNull()
    expect(
      await resolveGitHubTaskCacheAccountScope({
        host: 'github.com',
        wslDistro: 'Ubuntu',
        env: { GH_CONFIG_DIR: ghDir }
      })
    ).toBeNull()

    // Non-matching host token (GH_TOKEN for GHES) does not bypass GHES hosts.yml lookup.
    const xdgDir = join(ghDir, 'xdg')
    await mkdir(join(xdgDir, 'gh'), { recursive: true })
    await writeFile(
      join(xdgDir, 'gh', 'hosts.yml'),
      'ghe.corp.internal:\n  user: corp-user\n',
      'utf8'
    )
    const gheScope = await resolveGitHubTaskCacheAccountScope({
      host: 'ghe.corp.internal',
      env: { XDG_CONFIG_HOME: xdgDir, GH_TOKEN: 'ignored-for-ghes' }
    })
    expect(gheScope).toContain('corp-user')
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

  it('matches comma-separated label alternatives as OR and repeated label qualifiers as AND (r5109006602)', () => {
    const labelIssues: MainWorkItem[] = [
      makeIssue(201, { title: 'Bug only', labels: ['bug'] }),
      makeIssue(202, { title: 'Enhancement only', labels: ['enhancement'] }),
      makeIssue(203, { title: 'Both labels', labels: ['bug', 'enhancement'] }),
      makeIssue(204, { title: 'Needs info comma label', labels: ['needs info, blocked'] }),
      makeIssue(205, { title: 'Needs info only', labels: ['needs info'] })
    ]

    const orMatched = filterAndRankCachedIssues(
      labelIssues,
      parseTaskQuery('is:issue label:bug,enhancement')
    )
    expect(orMatched.map((item) => item.number)).toEqual([203, 202, 201])

    const andMatched = filterAndRankCachedIssues(
      labelIssues,
      parseTaskQuery('is:issue label:bug label:enhancement')
    )
    expect(andMatched.map((item) => item.number)).toEqual([203])

    const literalComma = filterAndRankCachedIssues(
      labelIssues,
      parseTaskQuery('is:issue label:"needs info, blocked"')
    )
    expect(literalComma.map((item) => item.number)).toEqual([204])
  })

  it('keeps quoted phrases on contiguous substring matching instead of fuzzy subsequence (r5109006609)', () => {
    const phraseIssues: MainWorkItem[] = [
      makeIssue(301, { title: 'Fix cache bug in CLI' }),
      makeIssue(302, { title: 'Fix cache invalidation bug in sidebar' })
    ]

    const quotedMatch = filterAndRankCachedIssues(
      phraseIssues,
      parseTaskQuery('is:issue "cache bug"')
    )
    expect(quotedMatch.map((item) => item.number)).toEqual([301])

    const unquotedMatch = filterAndRankCachedIssues(
      phraseIssues,
      parseTaskQuery('is:issue cache bug')
    )
    expect(unquotedMatch.map((item) => item.number)).toEqual([301, 302])
  })
})
