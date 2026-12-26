import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getRemoteCommitUrl, getRemoteFileUrl } from './repo-remote-queries'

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
  vi.unstubAllEnvs()
  await rm(repo, { recursive: true, force: true })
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
