import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  }).trim()
}

/** Main checkout at `root/vault` whose `.git` file points at a gitdir elsewhere, with core.worktree set. */
export function initSeparatedDotGitRepo(root: string): string {
  const meta = join(root, 'git', 'tracker')
  const vault = join(root, 'vault')
  mkdirSync(meta, { recursive: true })
  mkdirSync(vault, { recursive: true })
  git(meta, ['init', '-q'])
  git(meta, ['config', 'core.worktree', vault])
  writeFileSync(join(vault, '.git'), `gitdir: ${join(meta, '.git').replace(/\\/g, '/')}\n`, 'utf8')
  writeFileSync(join(vault, 'note.md'), 'one\n', 'utf8')
  git(vault, ['add', 'note.md'])
  git(vault, ['commit', '-q', '-m', 'one'])
  return vault
}
