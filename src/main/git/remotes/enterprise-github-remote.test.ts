import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { ghExecFileAsyncMock, resolveWithSshGMock } = vi.hoisted(() => ({
  ghExecFileAsyncMock: vi.fn(),
  resolveWithSshGMock: vi.fn()
}))

vi.mock('../command-runner/hosted-cli/gh-exec-file', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ghExecFileAsync: ghExecFileAsyncMock
}))

vi.mock('../../ssh/config/ssh-g-config-resolution', () => ({
  resolveWithSshG: resolveWithSshGMock
}))

import { getRemoteCommitUrl, getRemoteFileUrl } from './repo-remote-queries'
import {
  _resetGitHubHostAuthCache,
  getEnterpriseGitHubRepoSlugForRemoteUrl
} from '../../github/repositories/github-enterprise-repository'
import { resolveGitHubApiRepositoryProbe } from '../../github/repositories/github-api-repository-probe'
import { _resetSshHostnameResolutionCache } from '../../github/repositories/github-ssh-host-alias-resolution'

describe('Enterprise web links', () => {
  let repoPath: string

  const git = (...args: string[]) => execFileSync('git', args, { cwd: repoPath, encoding: 'utf8' })

  beforeEach(() => {
    repoPath = mkdtempSync(join(tmpdir(), 'orca-enterprise-commit-'))
    git('init', '--quiet')
    ghExecFileAsyncMock.mockReset()
    ghExecFileAsyncMock.mockResolvedValue({
      stdout: 'github.example.com\n  ✓ Logged in to github.example.com account developer (keyring)',
      stderr: ''
    })
    resolveWithSshGMock.mockReset()
    resolveWithSshGMock.mockResolvedValue(null)
    _resetGitHubHostAuthCache()
    _resetSshHostnameResolutionCache()
  })

  afterEach(() => {
    rmSync(repoPath, { recursive: true, force: true })
  })

  it.each([
    'https://github.example.com/Org/Repo.git',
    'git@github.example.com:Org/Repo.git',
    'ssh://git@github.example.com:2222/Org/Repo.git',
    'git+ssh://git@github.example.com/Org/Repo.git'
  ])('opens a commit for an authenticated Enterprise remote: %s', async (remote) => {
    git('remote', 'add', 'origin', remote)

    await expect(getRemoteCommitUrl(repoPath, ' abc123 ')).resolves.toBe(
      'https://github.example.com/Org/Repo/commit/abc123'
    )
    await expect(getRemoteCommitUrl(repoPath, ' ')).resolves.toBeNull()
    git('remote', 'set-url', 'origin', 'https://gitlab.example.com/Org/Repo.git')
    await expect(getRemoteCommitUrl(repoPath, 'abc123')).resolves.toBeNull()
  })

  it('opens a file for an authenticated Enterprise remote', async () => {
    git('remote', 'add', 'origin', 'git@github.example.com:Org/Repo.git')
    git('checkout', '-q', '-b', 'main')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    const sha = git('rev-parse', 'HEAD').trim()

    await expect(getRemoteFileUrl(repoPath, 'src/a.ts', 5)).resolves.toBe(
      `https://github.example.com/Org/Repo/blob/${sha}/src/a.ts#L5`
    )
  })

  it('uses one auth snapshot across private remotes and retries unconfirmed hosts next time', async () => {
    git('remote', 'add', 'a', 'https://other.example.com/Org/Other.git')
    git('remote', 'add', 'b', 'https://new.example.com/Org/Other.git')
    git('remote', 'add', 'origin', 'https://github.example.com/Org/Repo.git')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    const sha = git('rev-parse', 'HEAD').trim()
    ghExecFileAsyncMock
      .mockRejectedValueOnce({
        stderr:
          'github.example.com\n  ✓ Logged in to github.example.com account developer (keyring)'
      })
      .mockResolvedValue({
        stdout: 'new.example.com\n  ✓ Logged in to new.example.com account developer (keyring)',
        stderr: ''
      })

    await expect(getRemoteFileUrl(repoPath, 'file.ts', 1)).resolves.toBe(
      `https://github.example.com/Org/Repo/blob/${sha}/file.ts#L1`
    )
    git('remote', 'set-url', 'origin', 'https://new.example.com/Org/Repo.git')
    await expect(getRemoteFileUrl(repoPath, 'file.ts', 1)).resolves.toBe(
      `https://new.example.com/Org/Repo/blob/${sha}/file.ts#L1`
    )
  })

  it('retries an unreadable inventory on the next file request', async () => {
    git('remote', 'add', 'a', 'https://other.example.com/Org/Other.git')
    git('remote', 'add', 'origin', 'https://github.example.com/Org/Repo.git')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    const sha = git('rev-parse', 'HEAD').trim()
    ghExecFileAsyncMock.mockRejectedValueOnce(new Error('gh unavailable'))

    await expect(getRemoteFileUrl(repoPath, 'file.ts', 1)).resolves.toBeNull()
    await expect(getRemoteFileUrl(repoPath, 'file.ts', 1)).resolves.toBe(
      `https://github.example.com/Org/Repo/blob/${sha}/file.ts#L1`
    )
  })

  it.each([true, false])(
    'keeps reused decisions local when the new sign-in state is %s',
    async (signedIn) => {
      git('remote', 'add', 'a', 'https://other.example.com/Org/Other.git')
      git('remote', 'add', 'origin', 'git@work-github:Org/Repo.git')
      git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one')
      git('update-ref', 'refs/remotes/origin/main', 'HEAD')
      const sha = git('rev-parse', 'HEAD').trim()
      let active = !signedIn
      ghExecFileAsyncMock.mockImplementation(async () => ({
        stdout: active
          ? 'github.example.com\n  ✓ Logged in to github.example.com account developer (keyring)'
          : 'You are not logged into any GitHub hosts.',
        stderr: ''
      }))
      resolveWithSshGMock.mockImplementation(async () => {
        active = signedIn
        return { hostname: 'github.example.com' }
      })

      const url = `https://github.example.com/Org/Repo/blob/${sha}/file.ts#L1`
      await expect(getRemoteFileUrl(repoPath, 'file.ts', 1)).resolves.toBe(signedIn ? null : url)
      await expect(getRemoteFileUrl(repoPath, 'file.ts', 1)).resolves.toBe(signedIn ? url : null)
    }
  )

  it('keeps a local PR candidate probe verifiable when it joins a partial file inventory', async () => {
    const remote = 'https://github.example.com/Org/Repo.git'
    git('remote', 'add', 'origin', remote)
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    ghExecFileAsyncMock.mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      throw Object.assign(new Error('partial inventory'), {
        stderr:
          'alternate.example.com\n  ✓ Logged in to alternate.example.com account developer (keyring)'
      })
    })

    const file = getRemoteFileUrl(repoPath, 'file.ts', 1)
    await started.promise
    const probe = getEnterpriseGitHubRepoSlugForRemoteUrl(
      repoPath,
      remote,
      null,
      {},
      { requireVerifiedSshProbe: true }
    )
    release.resolve()
    await expect(file).resolves.toBeNull()
    expect(resolveGitHubApiRepositoryProbe(await probe, true)).toBeNull()
  })

  it('does not infer a unique web port from a reused partial inventory', async () => {
    git('remote', 'add', 'a', 'https://other.example.com/Org/Other.git')
    git('remote', 'add', 'origin', 'git@work-github:Org/Repo.git')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    resolveWithSshGMock.mockResolvedValue({ hostname: 'github.example.com' })
    ghExecFileAsyncMock.mockRejectedValueOnce({
      stderr:
        'github.example.com:8443\n  ✓ Logged in to github.example.com:8443 account developer (keyring)'
    })

    await expect(getRemoteFileUrl(repoPath, 'file.ts', 1)).resolves.toBeNull()
  })

  it('preserves the authenticated web port instead of the SSH transport port', async () => {
    ghExecFileAsyncMock.mockResolvedValue({
      stdout:
        'github.example.com:8443\n  ✓ Logged in to github.example.com:8443 account developer (keyring)',
      stderr: ''
    })
    git('remote', 'add', 'origin', 'https://github.example.com:8443/Org/Repo.git')
    await expect(getRemoteCommitUrl(repoPath, 'abc123')).resolves.toBe(
      'https://github.example.com:8443/Org/Repo/commit/abc123'
    )
    git('remote', 'set-url', 'origin', 'ssh://git@github.example.com:2222/Org/Repo.git')
    await expect(getRemoteCommitUrl(repoPath, 'abc123')).resolves.toBe(
      'https://github.example.com:8443/Org/Repo/commit/abc123'
    )
  })

  it('resolves an SSH alias to the authenticated Enterprise web host', async () => {
    git('remote', 'add', 'origin', 'git@work-github:Org/Repo.git')
    resolveWithSshGMock.mockResolvedValue({ hostname: 'github.example.com' })

    await expect(getRemoteCommitUrl(repoPath, 'abc123')).resolves.toBe(
      'https://github.example.com/Org/Repo/commit/abc123'
    )
  })

  it('honors Git insteadOf rewrites and leaves public forge links working without gh', async () => {
    git('config', 'url.https://github.example.com/.insteadOf', 'work:')
    git('remote', 'add', 'origin', 'work:Org/Repo.git')
    await expect(getRemoteCommitUrl(repoPath, 'abc123')).resolves.toBe(
      'https://github.example.com/Org/Repo/commit/abc123'
    )

    ghExecFileAsyncMock.mockRejectedValue(new Error('gh unavailable'))
    git('remote', 'set-url', 'origin', 'git@github.com:Org/Repo.git')
    await expect(getRemoteCommitUrl(repoPath, 'abc123')).resolves.toBe(
      'https://github.com/Org/Repo/commit/abc123'
    )
    git('remote', 'set-url', 'origin', 'git@gitlab.com:group/sub/repo.git')
    await expect(getRemoteCommitUrl(repoPath, 'abc123')).resolves.toBe(
      'https://gitlab.com/group/sub/repo/-/commit/abc123'
    )
    git('remote', 'set-url', 'origin', 'git@bitbucket.org:team/repo.git')
    await expect(getRemoteCommitUrl(repoPath, 'abc123')).resolves.toBe(
      'https://bitbucket.org/team/repo/commits/abc123'
    )
    git('remote', 'set-url', 'origin', 'https://unknown.example.com/Org/Repo.git')
    await expect(getRemoteCommitUrl(repoPath, 'abc123')).resolves.toBeNull()
  })
})
