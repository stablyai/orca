// A `C:\` project whose runtime is WSL runs its upstream probe's Git in that distro (32e804dd6f9).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as GateModule from '../../wsl/discovery/wsl-background-distro-gate'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeStore } from '../construction/runtime-store-contract'

const { probeRepoUpstream } = vi.hoisted(() => ({
  probeRepoUpstream: vi.fn(async () => ({ upstream: null, origin: null }))
}))

vi.mock('../../github/client/fetch/repo-slug-upstream', () => ({ probeRepoUpstream }))
vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof GateModule>()),
  readWslDistroRunningState: async () => 'stopped'
}))

import { setLocalGitRuntimeRouter } from '../../git/command-runner/host-routing/local-git-runtime-route'
import { resetWslStoppedDistroHoldsForTests } from '../../wsl/filesystem/wsl-stopped-distro-hold'
import { RuntimeRepositoryForkBackfill } from './runtime-repository-fork-backfill'

const platform = process.platform
const repo: Repo = {
  id: 'repo-1',
  path: 'C:\\src\\app',
  displayName: 'app',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  resetWslStoppedDistroHoldsForTests()
  setLocalGitRuntimeRouter(() => 'GitRuntimeDistro')
})

afterEach(() => {
  setLocalGitRuntimeRouter(null)
  Object.defineProperty(process, 'platform', { value: platform })
})

describe('fork backfill of a Windows-drive project with a WSL runtime', () => {
  it('neither probes nor writes while the runtime distro is stopped', async () => {
    const updateRepo = vi.fn(() => true)
    const fake = {
      getRepos: () => [repo],
      getRepo: (id: string) => (id === repo.id ? repo : undefined),
      updateRepo
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements the three RuntimeStore methods the backfill reads.
    const store = fake as unknown as RuntimeStore
    await new RuntimeRepositoryForkBackfill(() => store, vi.fn()).run()
    expect(probeRepoUpstream).not.toHaveBeenCalled()
    expect(updateRepo).not.toHaveBeenCalled()
  })
})
