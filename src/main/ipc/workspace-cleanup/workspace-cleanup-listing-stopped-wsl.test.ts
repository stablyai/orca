// Cleanup scans run unasked; a stopped WSL distro is refused, never listed through wsl.exe or as empty.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as GateModule from '../../wsl/discovery/wsl-background-distro-gate'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

const { listRepoWorktreeGraph } = vi.hoisted(() => ({
  listRepoWorktreeGraph: vi.fn(async () => [])
}))

vi.mock('../../workspaces/catalog/repo-worktrees', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listRepoWorktreeGraph
}))
vi.mock('../../workspaces/execution-host/project-runtime-git-options', () => ({
  getLocalProjectWorktreeGitOptions: () => ({})
}))
vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof GateModule>()),
  readWslDistroRunningState: async () => 'stopped'
}))

import { WslDistroStoppedError } from '../../wsl/filesystem/wsl-unc-access-gate'
import { resetWslStoppedDistroHoldsForTests } from '../../wsl/filesystem/wsl-stopped-distro-hold'
import { listCleanupGitWorktrees } from './workspace-cleanup-worktree-listing'

const platform = process.platform
const repo: Repo = {
  id: 'repo-1',
  path: '\\\\wsl.localhost\\CleanupDistro\\home\\dev\\repo',
  displayName: 'repo',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  resetWslStoppedDistroHoldsForTests()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

it("refuses to list a stopped distro's worktrees instead of running Git there", async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked runtime options never read the store.
  const store = {} as RuntimeStore
  await expect(listCleanupGitWorktrees(store, repo, false)).rejects.toBeInstanceOf(
    WslDistroStoppedError
  )
  expect(listRepoWorktreeGraph).not.toHaveBeenCalled()
})
