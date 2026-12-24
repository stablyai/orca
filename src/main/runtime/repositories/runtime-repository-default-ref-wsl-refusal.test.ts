// A default-branch read the WSL admission refuses is unknown, never "no default".
import { expect, it, vi } from 'vitest'
import { WslGitSkippedError } from '../../git/command-runner/host-routing/local-git-runtime-route'

vi.mock('../../wsl/filesystem/wsl-unc-access-gate', () => ({
  blockedWslGitForPath: async () => null
}))
vi.mock('../../git/refs/resolution/repo-default-base-ref', () => ({
  gitExecOptions: () => ({}),
  readDefaultBaseRefWithLocalGit: async () => {
    throw new WslGitSkippedError('Ubuntu', 'distro-stopped')
  }
}))
vi.mock('../../git/refs/snapshot/branch-ref-snapshot', () => ({
  snapshotRemoteNames: async () => ['origin']
}))

import { RuntimeRepositoryRefQueries } from './runtime-repository-ref-queries'
import type { Repo } from '../../../shared/repository/repo-types'

it('reports the refusing distro when admission refuses the default-branch read', async () => {
  const repo: Repo = {
    id: 'repo',
    path: 'C:\\src\\app',
    displayName: 'app',
    badgeColor: '',
    addedAt: 0,
    kind: 'git'
  }
  const queries = new RuntimeRepositoryRefQueries({ resolveRepo: async () => repo })

  expect(await queries.getDefault('repo')).toEqual({
    defaultBaseRef: null,
    remoteCount: 0,
    refusedWslDistro: 'Ubuntu',
    refusedWslDistroState: 'unverifiable'
  })
})
