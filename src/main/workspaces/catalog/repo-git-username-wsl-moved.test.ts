// A project a committed WSL move gave to its host keeps a retained local row for downgrade.
// The username probe must not run that row's `git remote` through wsl.exe.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'

const { resolveLocalGitUsernameDetailed } = vi.hoisted(() => ({
  resolveLocalGitUsernameDetailed: vi.fn(async (_path: string) => ({
    username: 'dev',
    authoritative: true
  }))
}))

vi.mock('../../git/repositories/git-username', () => ({ resolveLocalGitUsernameDetailed }))
vi.mock('../../wsl/filesystem/wsl-unc-access-gate', () => ({
  wslDistroForPath: () => 'Ubuntu',
  blockedWslDistroForPath: async () => null,
  wslGitRuntimeDistro: () => null
}))

import { wslMoveCutoverFixture } from '../../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { loadWslMoveFence } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { enrichRepoGitUsernames } from './repo-git-username-enrichment'

const movedRepo: Repo = {
  id: 'repo-1',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo-1',
  displayName: 'repo-1',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
}
const otherRepo: Repo = {
  ...movedRepo,
  id: 'repo-2',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo-2'
}

describe("the git username probe of a moved project's retained local row", () => {
  let userDataPath: string
  let emptyPath: string
  beforeEach(() => {
    resolveLocalGitUsernameDetailed.mockClear()
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-moved-username-'))
    emptyPath = mkdtempSync(join(tmpdir(), 'wsl-moved-username-none-'))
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

  it('probes the project that never moved and never the moved one', async () => {
    const changed = new Promise<void>((resolve) => {
      enrichRepoGitUsernames(
        { getRepos: () => [movedRepo, otherRepo], setResolvedRepoGitUsername: () => true },
        { onChanged: resolve }
      )
    })
    await changed
    expect(resolveLocalGitUsernameDetailed.mock.calls.map(([path]) => path)).toEqual([
      otherRepo.path
    ])
  })
})
