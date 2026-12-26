import { describe, expect, it, vi } from 'vitest'

vi.mock('../../github/repositories/github-ssh-host-alias-resolution', () => ({
  resolveSshConfigHostname: vi.fn(async (host: string) =>
    host === 'gitlab-work'
      ? { hostname: 'gitlab.example.com', resolved: true }
      : { hostname: null, resolved: false }
  )
}))

import { resolveGitLabSshAliasProjectRef } from './glab-ssh-project-ref'

describe('resolveGitLabSshAliasProjectRef', () => {
  it('uses the SSH HostName while preserving the project namespace', async () => {
    await expect(
      resolveGitLabSshAliasProjectRef(
        { host: 'gitlab-work', path: 'team/subgroup/repo' },
        '/tmp/repo'
      )
    ).resolves.toEqual({
      host: 'gitlab.example.com',
      path: 'team/subgroup/repo'
    })
  })
})
