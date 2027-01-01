import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as gh from '../command-runner/hosted-cli/gh-exec-file'
import { getDefaultRemote, getRemoteCommitUrl, getRemoteFileUrl } from './repo-remote-queries'

let repo = ''

const git = (...args: string[]): string =>
  execFileSync('git', ['-c', 'commit.gpgSign=false', ...args], {
    cwd: repo,
    stdio: 'pipe',
    encoding: 'utf8'
  }).trim()

const commit = (message: string): string => {
  git('commit', '-q', '--allow-empty', '-m', message)
  return git('rev-parse', 'HEAD')
}

beforeEach(async () => {
  repo = await realpath(await mkdtemp(join(tmpdir(), 'orca-unrelated-link-')))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(repo, 'no-global-gitconfig'))
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Orca Test')
  git('config', 'user.email', 'orca@example.invalid')
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(repo, { recursive: true, force: true })
})

it('falls back to origin when the default branch tracks another local branch', async () => {
  commit('initial')
  git('branch', 'local-base')
  git('branch', '--set-upstream-to=local-base', 'main')
  git('remote', 'add', 'origin', 'https://github.com/acme/widget.git')

  expect(await getDefaultRemote(repo)).toBe('origin')
})

it('guesses only tracked origin branches when main is local and origin/HEAD is missing', async () => {
  const pushed = commit('pushed')
  git('remote', 'add', 'origin', 'https://github.com/acme/widget.git')
  git('update-ref', 'refs/remotes/origin/develop', pushed)
  commit('unpushed')

  expect(await getRemoteFileUrl(repo, 'a.ts', 1)).toBe(
    'https://github.com/acme/widget/blob/HEAD/a.ts#L1'
  )

  git('remote', 'add', 'vendor', 'https://github.com/vendor/library.git')
  git('update-ref', 'refs/remotes/vendor/trunk', pushed)
  git('symbolic-ref', 'refs/remotes/vendor/HEAD', 'refs/remotes/vendor/trunk')
  expect(await getRemoteFileUrl(repo, 'a.ts', 1)).toBe(
    'https://github.com/acme/widget/blob/HEAD/a.ts#L1'
  )

  git('update-ref', 'refs/remotes/origin/master', pushed)
  expect(await getRemoteFileUrl(repo, 'a.ts', 1)).toBe(
    'https://github.com/acme/widget/blob/master/a.ts#L1'
  )
})

it('links only to a remote known to hold the work, never to an unrelated repo', async () => {
  const pushed = commit('pushed')
  git('remote', 'add', 'fork', 'https://github.com/acme/widget.git')
  // A bare clone has no tracking refs, so only being the sole remote identifies the repo.
  expect(await getRemoteFileUrl(repo, 'a.ts', 1)).toBe(
    'https://github.com/acme/widget/blob/HEAD/a.ts#L1'
  )
  expect(await getRemoteCommitUrl(repo, pushed)).toBe(
    `https://github.com/acme/widget/commit/${pushed}`
  )

  git('remote', 'add', 'origin', join(repo, 'unsupported.git'))
  expect(await getRemoteFileUrl(repo, 'a.ts', 1)).toBeNull()
  expect(await getRemoteCommitUrl(repo, pushed)).toBeNull()

  git('update-ref', 'refs/remotes/fork/main', pushed)
  git('symbolic-ref', 'refs/remotes/fork/HEAD', 'refs/remotes/fork/main')
  const unpushed = commit('unpushed')
  expect(await getRemoteCommitUrl(repo, pushed)).toBe(
    `https://github.com/acme/widget/commit/${pushed}`
  )
  expect(await getRemoteCommitUrl(repo, unpushed)).toBeNull()
})

it('links a file published to both an authenticated Enterprise origin and a public upstream to origin', async () => {
  vi.spyOn(gh, 'ghExecFileAsync').mockResolvedValue({
    stdout:
      'ghe.example.com\n  ✓ Logged in to ghe.example.com account alice (keyring)\n  - Active account: true\n',
    stderr: ''
  })
  const sha = commit('published')
  git('remote', 'add', 'origin', 'https://ghe.example.com/team/widget.git')
  git('remote', 'add', 'upstream', 'https://github.com/public/widget.git')
  git('update-ref', 'refs/remotes/origin/main', sha)
  git('update-ref', 'refs/remotes/upstream/main', sha)
  expect(await getRemoteFileUrl(repo, 'a.ts', 1)).toBe(
    `https://ghe.example.com/team/widget/blob/${sha}/a.ts#L1`
  )
})
