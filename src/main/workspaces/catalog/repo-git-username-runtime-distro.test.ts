// A `C:\` project whose runtime is a WSL distro runs its username Git in that distro (E9).
import { describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'

const { resolveLocalGitUsernameDetailed } = vi.hoisted(() => ({
  resolveLocalGitUsernameDetailed: vi.fn(async (_path: string) => ({
    username: 'dev',
    authoritative: true
  }))
}))

vi.mock('../../git/repositories/git-username', () => ({ resolveLocalGitUsernameDetailed }))
vi.mock('../execution-host/project-runtime-git-options', () => ({
  indexProjectRuntimeReadGitOptions: (_store: unknown, repos: readonly Repo[]) =>
    new Map(repos.filter((r) => r.id === 'wsl-runtime').map((r) => [r, { wslDistro: 'Ubuntu' }]))
}))
vi.mock('../../wsl/filesystem/wsl-unc-access-gate', () => ({
  wslDistroForPath: (_path: string, wslDistro?: string | null) => wslDistro ?? null,
  blockedWslDistroForPath: async (_path: string, wslDistro?: string | null) =>
    wslDistro === 'Ubuntu' ? { distro: 'Ubuntu', state: 'stopped' } : null
}))

import { enrichRepoGitUsernames } from './repo-git-username-enrichment'

const repo = (id: string, path: string): Repo => ({
  id,
  path,
  displayName: id,
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
})

describe('git username enrichment of a project whose runtime distro is stopped', () => {
  it('skips it and probes the host project', async () => {
    const wslRuntime = repo('wsl-runtime', 'C:\\src\\wsl-runtime')
    const host = repo('host', 'C:\\src\\host')
    await new Promise<void>((resolve) => {
      enrichRepoGitUsernames(
        { getRepos: () => [wslRuntime, host], setResolvedRepoGitUsername: () => true },
        { onChanged: resolve }
      )
    })
    expect(resolveLocalGitUsernameDetailed.mock.calls.map(([path]) => path)).toEqual([
      'C:\\src\\host'
    ])
  })
})
