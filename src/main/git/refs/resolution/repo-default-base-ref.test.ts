import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { readDefaultBaseRefWithLocalGit } from './repo-default-base-ref'

let repo: string

async function git(...args: string[]): Promise<void> {
  await gitExecFileAsync(args, { cwd: repo })
}

beforeEach(async () => {
  repo = await realpath(await mkdtemp(join(tmpdir(), 'orca-default-base-ref-')))
  // A developer's global init.defaultBranch would otherwise change the expected default.
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(repo, 'no-global-gitconfig'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  await git('init', '--initial-branch=trunk')
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']
  await git(...identity, 'commit', '--allow-empty', '-m', 'init')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(repo, { recursive: true, force: true, maxRetries: 3 })
})

it('falls back to the checked-out branch in a repo with no remote', async () => {
  await expect(readDefaultBaseRefWithLocalGit({ cwd: repo })).resolves.toBe('refs/heads/trunk')
  await git('checkout', '--detach')
  await expect(readDefaultBaseRefWithLocalGit({ cwd: repo })).resolves.toBeNull()
  await git('checkout', '--orphan', 'unborn')
  await expect(readDefaultBaseRefWithLocalGit({ cwd: repo })).resolves.toBeNull()
})

it('matches nested branch names exactly and ignores tags and descendants', async () => {
  await git('checkout', '-b', 'team/trunk')
  await git('config', 'init.defaultBranch', 'missing')
  await git('branch', 'missing/child')
  await git('tag', 'missing')
  await expect(readDefaultBaseRefWithLocalGit({ cwd: repo })).resolves.toBe('refs/heads/team/trunk')
})

it('prefers an existing init.defaultBranch over the checked-out branch', async () => {
  await git('checkout', '-b', 'feature')
  await git('config', 'init.defaultBranch', 'mainline')
  await expect(readDefaultBaseRefWithLocalGit({ cwd: repo })).resolves.toBe('refs/heads/feature')
  await git('branch', 'mainline')
  await expect(readDefaultBaseRefWithLocalGit({ cwd: repo })).resolves.toBe('refs/heads/mainline')
})

it('keeps no default base for a repo with a remote but no default probe', async () => {
  await git('remote', 'add', 'upstream', 'https://example.invalid/repo.git')
  await expect(readDefaultBaseRefWithLocalGit({ cwd: repo })).resolves.toBeNull()
})

it('invalidates cached default base when a non-origin remote HEAD symref is retargeted', async () => {
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']
  const headOid = (await gitExecFileAsync(['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()
  await git('remote', 'add', 'gitea', 'https://example.invalid/repo.git')
  await git('update-ref', 'refs/remotes/gitea/main', headOid)
  await git(...identity, 'commit', '--allow-empty', '-m', 'develop')
  const devOid = (await gitExecFileAsync(['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()
  await git('update-ref', 'refs/remotes/gitea/develop', devOid)
  await git('symbolic-ref', 'refs/remotes/gitea/HEAD', 'refs/remotes/gitea/main')

  await expect(readDefaultBaseRefWithLocalGit({ cwd: repo })).resolves.toBe('gitea/main')

  await git('symbolic-ref', 'refs/remotes/gitea/HEAD', 'refs/remotes/gitea/develop')
  await expect(readDefaultBaseRefWithLocalGit({ cwd: repo })).resolves.toBe('gitea/develop')
})
