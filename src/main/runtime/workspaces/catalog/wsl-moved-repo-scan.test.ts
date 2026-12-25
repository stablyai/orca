// A project a committed WSL move gave to its host keeps a retained local row for downgrade. Its
// Git runs on the host now, so the desktop's catalog scans must never read it through wsl.exe.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WorktreeListingModule from '../../../git/worktrees/catalog/worktree-listing'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { Repo } from '../../../../shared/repository/repo-types'

const { readTranslatedWorktreeGraph } = vi.hoisted(() => ({
  readTranslatedWorktreeGraph: vi.fn(async (_repoPath: string): Promise<GitWorktreeInfo[]> => [])
}))

vi.mock('../../../git/worktrees/catalog/worktree-list-reader', () => ({
  readTranslatedWorktreeGraph
}))
vi.mock('../../../git/worktrees/catalog/worktree-listing', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeListingModule>()),
  annotateSparseCheckoutStatus: async (_repoPath: string, worktrees: GitWorktreeInfo[]) => worktrees
}))
vi.mock('./repo-worktree-admin-fingerprint', () => ({
  createLocalAdminFingerprintVerifier: () => undefined
}))

import { _resetWorktreeScanCacheForTests } from '../../../git/worktrees/catalog/worktree-scan-cache'
import { wslMoveCutoverFixture } from '../../../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { loadWslMoveFence } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

const movedRepo: Repo = {
  id: 'repo-1',
  path: '/repos/moved',
  displayName: 'moved',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
}
const otherRepo: Repo = { ...movedRepo, id: 'repo-2', path: '/repos/other', displayName: 'other' }

describe("a moved project's retained local row", () => {
  let userDataPath: string
  let emptyPath: string
  beforeEach(() => {
    _resetWorktreeScanCacheForTests()
    readTranslatedWorktreeGraph.mockClear()
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-moved-repo-scan-'))
    emptyPath = mkdtempSync(join(tmpdir(), 'wsl-moved-repo-none-'))
    seedWslMoveCutover(
      userDataPath,
      wslMoveCutoverFixture('m0', 'retained', {}, { repoIds: ['repo-1'] })
    )
    loadWslMoveFence(userDataPath)
  })
  afterEach(() => {
    loadWslMoveFence(emptyPath)
    rmSync(userDataPath, { recursive: true, force: true })
    rmSync(emptyPath, { recursive: true, force: true })
  })

  it('is never scanned with Git, while a project that did not move still is', async () => {
    const runtime = new OrcaRuntimeService(
      partialRuntimeStore({
        getProjects: () => [],
        getRepos: () => [movedRepo, otherRepo],
        getRepo: (id) => [movedRepo, otherRepo].find((repo) => repo.id === id)
      })
    )
    await runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER).catch(() => undefined)
    const scanned = readTranslatedWorktreeGraph.mock.calls.map((call) => call[0])
    expect(scanned).toContain(otherRepo.path)
    expect(scanned).not.toContain(movedRepo.path)
  })
})
