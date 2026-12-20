import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { gitPush } from './remote'
import { persistWorktreeCreationBase } from '../worktrees/creation/worktree-add-base-config'

describe('first publish without a configured push remote (real Git)', () => {
  const roots: string[] = []

  afterEach(() => {
    vi.unstubAllEnvs()
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true })
    }
  })

  function createUntrackedWorktree(remotes: string[]) {
    const root = mkdtempSync(join(tmpdir(), 'orca-first-publish-remote-'))
    roots.push(root)
    const noGlobalConfig = join(root, 'no-global-gitconfig')
    vi.stubEnv('GIT_CONFIG_GLOBAL', noGlobalConfig)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    const env = { ...process.env, HOME: root, GIT_CONFIG_GLOBAL: noGlobalConfig }
    const git = (cwd: string, ...args: string[]): string =>
      execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const repoPath = join(root, 'repo')
    execFileSync('git', ['init', '-q', '-b', 'master', repoPath], { env })
    git(repoPath, 'config', 'user.name', 'Orca Test')
    git(repoPath, 'config', 'user.email', 'orca@example.test')
    git(repoPath, 'config', 'commit.gpgSign', 'false')
    git(repoPath, 'commit', '-q', '--allow-empty', '-m', 'init')
    for (const name of remotes) {
      const barePath = join(root, `${name}.git`)
      execFileSync('git', ['init', '-q', '--bare', '-b', 'master', barePath], { env })
      git(repoPath, 'remote', 'add', name, barePath)
      git(repoPath, 'push', '-q', name, 'master')
    }
    const worktreePath = join(root, 'feature')
    git(repoPath, 'worktree', 'add', '-q', '--no-track', '-b', 'feature', worktreePath, 'master')
    git(worktreePath, 'commit', '-q', '--allow-empty', '-m', 'feature')
    const remoteBranches = (name: string): string =>
      git(join(root, `${name}.git`), 'branch', '--list', 'feature')
    return { worktreePath, remoteBranches }
  }

  it.each([
    { remotes: ['gitee'], publishedTo: 'gitee' },
    { remotes: ['upstream', 'origin'], publishedTo: 'origin' }
  ])('publishes $remotes to $publishedTo', async ({ remotes, publishedTo }) => {
    const { worktreePath, remoteBranches } = createUntrackedWorktree(remotes)
    await gitPush(worktreePath, true, undefined, { forceWithLease: true })
    for (const name of remotes) {
      expect(remoteBranches(name).includes('feature')).toBe(name === publishedTo)
    }
  })

  it('publishes to the recorded base remote when several remotes have no origin', async () => {
    const { worktreePath, remoteBranches } = createUntrackedWorktree(['github', 'gitee'])
    await persistWorktreeCreationBase(worktreePath, 'feature', 'gitee/master')
    await gitPush(worktreePath, true)
    expect(remoteBranches('gitee')).toContain('feature')
    expect(remoteBranches('github')).toBe('')
  })

  it('refuses to guess between several remotes without origin or a remote base', async () => {
    const { worktreePath, remoteBranches } = createUntrackedWorktree(['github', 'gitee'])
    await expect(gitPush(worktreePath, true)).rejects.toThrow(
      'Repo has multiple remotes (gitee, github) and no default is configured. Run `git config remote.pushDefault <remote>` to choose one.'
    )
    expect(remoteBranches('github') + remoteBranches('gitee')).toBe('')
  })
})
