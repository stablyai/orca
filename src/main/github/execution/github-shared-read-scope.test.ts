import { delimiter, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { githubWorktreeSharedReadScope } from './github-shared-read-scope'

it('never shares a gh scope between WSL repos, whose gh config comes from the guest env', () => {
  // A POSIX-absolute host value says nothing about the guest, which may set a cwd-relative config dir.
  const env = { ...process.env, GH_CONFIG_DIR: '/home/me/.config/gh' }
  const scope = (repo: string) =>
    githubWorktreeSharedReadScope({ cwd: `//wsl.localhost/Ubuntu/home/me/${repo}`, env })

  expect(scope('repo-a')).not.toBe(scope('repo-b'))
})

it('shares a gh scope across repos only when PATH finds the same gh from each cwd', () => {
  const scope = (path: string, repo: string) =>
    githubWorktreeSharedReadScope({
      cwd: resolve('/work', repo),
      env: { GH_CONFIG_DIR: resolve('/gh-config'), PATH: path }
    })
  const absolute = resolve('/bin')
  expect(scope(absolute, 'a')).toBe(scope(absolute, 'b'))
  // A relative entry finds each repo's own node_modules/.bin/gh first.
  const relative = `node_modules/.bin${delimiter}${absolute}`
  expect(scope(relative, 'a')).not.toBe(scope(relative, 'b'))
})
