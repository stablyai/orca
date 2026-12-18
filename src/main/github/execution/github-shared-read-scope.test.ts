import { expect, it } from 'vitest'
import { githubWorktreeSharedReadScope } from './github-shared-read-scope'

it('never shares a gh scope between WSL repos, whose gh config comes from the guest env', () => {
  // A POSIX-absolute host value says nothing about the guest, which may set a cwd-relative config dir.
  const env = { ...process.env, GH_CONFIG_DIR: '/home/me/.config/gh' }
  const scope = (repo: string) =>
    githubWorktreeSharedReadScope({ cwd: `//wsl.localhost/Ubuntu/home/me/${repo}`, env })

  expect(scope('repo-a')).not.toBe(scope('repo-b'))
})
