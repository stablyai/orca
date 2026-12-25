import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ghExecFileAsync } from '../command-runner/hosted-cli/gh-exec-file'
import { resolveLocalGitUsernameDetailed } from './git-username'

vi.mock('../command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
}))

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'commit.gpgSign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()

describe('git username resolution through an SSH alias remote (real Git and ssh config)', () => {
  let root = ''
  let home = ''
  let repo = ''

  beforeEach(() => {
    vi.mocked(ghExecFileAsync).mockReset()
    vi.mocked(ghExecFileAsync).mockResolvedValue({
      stdout: 'octo-login\n',
      stderr: ''
    })
    root = mkdtempSync(join(tmpdir(), 'orca-git-username-'))
    home = join(root, 'home')
    repo = join(root, 'repo')
    mkdirSync(join(home, '.ssh'), { recursive: true })
    writeFileSync(
      join(home, '.ssh', 'config'),
      'Host github-work\n  HostName github.com\nHost gitlab-work\n  HostName gitlab.com\n'
    )
    vi.stubEnv('HOME', home)
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-gitconfig'))
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    mkdirSync(repo)
    git(repo, 'init', '-q', '-b', 'main')
    git(repo, 'config', 'user.name', 'LocalAuthor')
    git(repo, 'config', 'user.email', 'local@example.invalid')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  it('uses the GitHub login when the remote host is an SSH config alias to github.com', async () => {
    git(repo, 'remote', 'add', 'origin', 'git@github-work:acme/app.git')

    await expect(resolveLocalGitUsernameDetailed(repo)).resolves.toEqual({
      username: 'octo-login',
      authoritative: true
    })
  })

  it('keeps the author name when an alias points at GitLab', async () => {
    git(repo, 'remote', 'add', 'origin', 'git@gitlab-work:acme/app.git')

    await expect(resolveLocalGitUsernameDetailed(repo)).resolves.toEqual({
      username: 'LocalAuthor',
      authoritative: true
    })
    expect(ghExecFileAsync).not.toHaveBeenCalled()
  })

  it('keeps the author name when the host has no SSH alias to a forge', async () => {
    git(repo, 'remote', 'add', 'origin', 'git@github-work-missing:acme/app.git')

    await expect(resolveLocalGitUsernameDetailed(repo)).resolves.toEqual({
      username: 'LocalAuthor',
      authoritative: true
    })
    expect(ghExecFileAsync).not.toHaveBeenCalled()
  })
})
