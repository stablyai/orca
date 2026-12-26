import { describe, expect, it, vi } from 'vitest'

vi.mock('../../github/repositories/github-ssh-host-alias-resolution', () => ({
  resolveSshConfigHostname: vi.fn(async (host: string) =>
    host === 'gitlab-work'
      ? { hostname: 'gitlab.example.com', resolved: true }
      : host === 'gitlab-443'
        ? { hostname: 'altssh.gitlab.com', resolved: true }
        : { hostname: null, resolved: false }
  )
}))

import { isSshTransportRemote, resolveGitLabSshAliasProjectRef } from './glab-ssh-project-ref'

describe('resolveGitLabSshAliasProjectRef', () => {
  it('uses the SSH HostName while preserving the project namespace', async () => {
    await expect(
      resolveGitLabSshAliasProjectRef(
        { host: 'gitlab-work', path: 'team/subgroup/repo' },
        '/tmp/repo'
      )
    ).resolves.toEqual({
      project: { host: 'gitlab.example.com', path: 'team/subgroup/repo' },
      settled: true
    })
  })

  it('normalizes SSH-over-443 aliases to the GitLab web host', async () => {
    await expect(
      resolveGitLabSshAliasProjectRef(
        { host: 'gitlab-443', path: 'team/subgroup/repo' },
        '/tmp/repo'
      )
    ).resolves.toEqual({
      project: { host: 'gitlab.com', path: 'team/subgroup/repo' },
      settled: true
    })
  })

  it('keeps an unresolved alias retryable instead of treating it as a missing project', async () => {
    await expect(
      resolveGitLabSshAliasProjectRef(
        { host: 'gitlab-timeout', path: 'team/subgroup/repo' },
        '/tmp/repo'
      )
    ).resolves.toEqual({
      project: null,
      settled: false
    })
  })

  it('only expands SSH transports', () => {
    expect(isSshTransportRemote('git@gitlab-work:team/repo.git')).toBe(true)
    expect(isSshTransportRemote('ssh://gitlab-work/team/repo.git')).toBe(true)
    expect(isSshTransportRemote('https://gitlab-work/team/repo.git')).toBe(false)
    expect(isSshTransportRemote('git://gitlab-work/team/repo.git')).toBe(false)
  })
})
