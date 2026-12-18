import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { BackendServiceCleanup } from '../backend/service-composition'
import { runHostedPRRead } from '../github/pull-requests/refresh/pr-refresh-coordinator'
import { startOrcadStats } from '../orcad/host-runtime/orcad-stats'

describe('headless PR refresh stats feed', () => {
  const dirs: string[] = []
  const cleanups: BackendServiceCleanup[] = []

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup({ failed: false })
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('counts registered background PR discoveries once per URL on headless hosts and unsubscribes on cleanup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-orcad-stats-'))
    dirs.push(dir)
    const repos = [
      {
        id: 'repo-1',
        path: join(dir, 'repo-1'),
        displayName: 'repo-1',
        badgeColor: '#000',
        addedAt: 1
      }
    ]
    const stats = startOrcadStats(
      dir,
      {
        subscribeEnrichedStatus: () => () => {},
        subscribePaneStatusClear: () => () => {}
      },
      (cleanup) => cleanups.push(cleanup),
      { getRepos: () => repos }
    )

    const pr = {
      number: 42,
      title: 'Fix stats',
      state: 'open' as const,
      url: 'https://github.com/stablyai/orca/pull/42',
      checksStatus: 'pending' as const,
      headBranch: 'fix-stats',
      baseBranch: 'main',
      isDraft: false,
      mergeable: 'MERGEABLE' as const,
      reviewDecision: null,
      checks: [],
      updatedAt: '2026-12-08T00:00:00Z'
    }
    const candidate = {
      repoId: 'repo-1',
      repoPath: repos[0].path,
      repoKind: 'git' as const,
      branch: 'fix-stats',
      worktreeId: 'repo-1::wt',
      cacheKey: 'repo-1::fix-stats'
    }

    await runHostedPRRead(candidate, async () => ({ kind: 'found', pr, fetchedAt: 1 }))
    await runHostedPRRead(candidate, async () => ({ kind: 'found', pr, fetchedAt: 2 }))
    await runHostedPRRead(
      { ...candidate, repoId: 'other', repoPath: join(dir, 'unregistered') },
      async () => ({
        kind: 'found',
        pr: { ...pr, number: 43, url: 'https://github.com/stablyai/orca/pull/43' },
        fetchedAt: 3
      })
    )
    expect(stats.getSummary().totalPRsCreated).toBe(1)

    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup({ failed: false })
    }
    await runHostedPRRead(candidate, async () => ({
      kind: 'found',
      pr: { ...pr, number: 44, url: 'https://github.com/stablyai/orca/pull/44' },
      fetchedAt: 4
    }))
    expect(stats.getSummary().totalPRsCreated).toBe(1)
  })
})
