import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Repo } from '../../../../shared/repository/repo-types'
import { Store } from '../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../persistence/persistence-test-harness'
import { makeSwappableStore, swapStore } from '../../../persistence/loading-store/store-swap'
import { registerWorktreeCatalogRoutes } from './worktree-catalog-live-route'
import { readWorktreeCatalog } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import { resolveWorktreeScanRuntime } from './runtime-worktree-scan-cache'

const directory = mkdtempSync(join(tmpdir(), 'orca-profile-catalog-'))
afterEach(async () => {
  setWorktreeCatalogRouteResolver(null)
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

it('keeps A-only worktrees authoritative after creating a B-only repo and returning to A', async () => {
  const a = createSqliteTestStore(Store, {
    dataFile: join(directory, 'a', 'orca-data.json'),
    profileId: 'a'
  })
  const b = createSqliteTestStore(Store, {
    dataFile: join(directory, 'b', 'orca-data.json'),
    profileId: 'b'
  })
  const live = makeSwappableStore(a)
  registerWorktreeCatalogRoutes(live)
  const repoA: Repo = {
    id: 'only-a',
    path: '/repo/a',
    displayName: 'a',
    badgeColor: 'blue',
    addedAt: 1,
    kind: 'git'
  }
  const repoB: Repo = { ...repoA, id: 'only-b', path: '/repo/b', displayName: 'b' }
  const list = (repo: Repo) =>
    readWorktreeCatalog(
      repo,
      resolveWorktreeScanRuntime(live, repo).runtimeKey,
      { kind: 'desktop', maxAgeMs: 5000 },
      {
        scan: async () => ({
          kind: 'rows',
          worktrees: [
            { path: repo.path, head: 'a', branch: 'main', isBare: false, isMainWorktree: true }
          ]
        })
      }
    )
  live.addRepo(repoA)
  expect((await list(repoA)).observation?.outcome).toMatchObject({
    kind: 'rows',
    worktrees: [{ path: '/repo/a' }]
  })
  swapStore(b)
  live.addRepo(repoB)
  expect((await list(repoB)).observation?.outcome).toMatchObject({
    kind: 'rows',
    worktrees: [{ path: '/repo/b' }]
  })
  swapStore(a)
  expect(live.getRepos().map((repo) => repo.id)).toEqual(['only-a'])
  expect((await list(repoA)).observation?.outcome).toMatchObject({
    kind: 'rows',
    worktrees: [{ path: '/repo/a' }]
  })
})
