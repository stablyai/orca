import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { gitPush } from './remote'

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
    const config = (key: string, value: string) => git(worktreePath, 'config', key, value)
    const remoteBranches = (name: string): string =>
      git(join(root, `${name}.git`), 'branch', '--list', 'feature')
    return { worktreePath, config, remoteBranches }
  }

  it('publishes to the sole remote when it is not named origin', async () => {
    const { worktreePath, remoteBranches } = createUntrackedWorktree(['gitee'])
    await gitPush(worktreePath, true, undefined, { forceWithLease: true })
    expect(remoteBranches('gitee')).toContain('feature')
  })

  it.each(['branch.feature.pushRemote', 'remote.pushDefault'])(
    'refuses to publish to the sole remote when %s is the local repository',
    async (key) => {
      const { worktreePath, config, remoteBranches } = createUntrackedWorktree(['gitee'])
      config(key, '.')
      await expect(gitPush(worktreePath, true)).rejects.toThrow(
        /^fatal: Push destination is configured to the local repository/
      )
      expect(remoteBranches('gitee')).toBe('')
    }
  )
})
