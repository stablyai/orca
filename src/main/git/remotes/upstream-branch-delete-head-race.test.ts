import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { gitDeleteUpstreamBranch } from './upstream-branch-delete'
import type * as CurrentBranch from '../../../shared/git/refs/git-current-branch'
import type * as EffectiveUpstream from '../../../shared/git/remotes/git-effective-upstream'

const race: {
  beforeResolve: null | (() => void)
  afterResolve?: () => void
  onBranchRead?: () => void
} = vi.hoisted(() => ({
  beforeResolve: null
}))

vi.mock('../../../shared/git/remotes/git-effective-upstream', async (importOriginal) => {
  const actual = await importOriginal<typeof EffectiveUpstream>()
  return {
    ...actual,
    resolveEffectiveGitUpstream: async (
      ...args: Parameters<typeof actual.resolveEffectiveGitUpstream>
    ) => {
      race.beforeResolve?.()
      const result = await actual.resolveEffectiveGitUpstream(...args)
      race.afterResolve?.()
      return result
    }
  }
})

vi.mock('../../../shared/git/refs/git-current-branch', async (importOriginal) => {
  const actual = await importOriginal<typeof CurrentBranch>()
  return {
    ...actual,
    getGitCurrentBranchName: async (...args: Parameters<typeof actual.getGitCurrentBranchName>) => {
      race.onBranchRead?.()
      return actual.getGitCurrentBranchName(...args)
    }
  }
})

describe('gitDeleteUpstreamBranch when HEAD moves during upstream resolution', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    race.beforeResolve = null
    delete race.afterResolve
    delete race.onBranchRead
    vi.unstubAllEnvs()
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  function createRepo() {
    const root = mkdtempSync(join(tmpdir(), 'orca-upstream-branch-race-'))
    tempPaths.push(root)
    const repoPath = join(root, 'repo')
    const originPath = join(root, 'origin.git')
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-gitconfig'))
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    const env = { ...process.env, HOME: root }
    const git = (...args: string[]): string =>
      execFileSync('git', args, {
        cwd: repoPath,
        encoding: 'utf8',
        env,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', originPath], { env })
    execFileSync('git', ['init', '-q', '-b', 'main', repoPath], { env })
    git('config', 'user.name', 'Orca Test')
    git('config', 'user.email', 'orca@example.test')
    git('config', 'commit.gpgSign', 'false')
    git('commit', '-q', '--allow-empty', '-m', 'init')
    git('remote', 'add', 'origin', originPath)
    git('push', '-q', '-u', 'origin', 'main')
    return { env, git, originPath, repoPath }
  }

  it.each([true, false])(
    'preserves the other upstream when HEAD moves (switch back: %s)',
    async (switchBack) => {
      const { env, git, originPath, repoPath } = createRepo()
      git('switch', '-q', '-c', 'other')
      git('push', '-q', '-u', 'origin', 'other')
      git('switch', '-q', '-c', 'feature')
      git('push', '-q', '-u', 'origin', 'feature')
      race.beforeResolve = () => git('switch', '-q', 'other')

      if (switchBack) {
        race.afterResolve = () => git('switch', '-q', 'feature')
      }
      const deletion = gitDeleteUpstreamBranch(repoPath, {
        localBranch: 'feature',
        upstreamName: 'origin/feature',
        baseBranch: 'main'
      })
      await (switchBack
        ? expect(deletion).resolves.toMatchObject({ status: 'deleted', branchName: 'feature' })
        : expect(deletion).rejects.toThrow('checked-out branch changed'))
      const heads = execFileSync('git', ['-C', originPath, 'for-each-ref', '--format=%(refname)'], {
        encoding: 'utf8',
        env
      })
      expect(heads).toBe(
        switchBack
          ? 'refs/heads/main\nrefs/heads/other\n'
          : 'refs/heads/feature\nrefs/heads/main\nrefs/heads/other\n'
      )
    }
  )

  it('keeps commits that reach the remote after the live check', async () => {
    const { git, repoPath } = createRepo()
    git('switch', '-q', '-c', 'feature')
    git('push', '-q', '-u', 'origin', 'feature')
    let reads = 0
    race.onBranchRead = () => {
      // The last branch read runs between the live check and the push.
      if (++reads === 3) {
        git('commit', '-q', '--allow-empty', '-m', 'late work')
        git('push', '-q', 'origin', 'feature')
      }
    }

    await expect(
      gitDeleteUpstreamBranch(repoPath, {
        localBranch: 'feature',
        upstreamName: 'origin/feature',
        baseBranch: 'main'
      })
    ).rejects.toThrow()
    expect(reads).toBe(3)
    expect(git('ls-remote', 'origin', 'refs/heads/feature')).toContain(
      git('rev-parse', 'HEAD').trim()
    )
  })
})
