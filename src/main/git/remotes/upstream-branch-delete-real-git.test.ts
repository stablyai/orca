import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitDeleteUpstreamBranchRequest } from '../../../shared/git/remotes/git-upstream-branch-delete'
import { gitDeleteUpstreamBranch as deleteUpstreamBranch } from './upstream-branch-delete'

const gitDeleteUpstreamBranch = (
  repoPath: string,
  request: Omit<GitDeleteUpstreamBranchRequest, 'upstreamName'> & { upstreamName?: string }
) => deleteUpstreamBranch(repoPath, { upstreamName: 'origin/feature', ...request })

describe('gitDeleteUpstreamBranch (real Git)', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    vi.unstubAllEnvs()
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  function createRepoWithOrigin() {
    const root = mkdtempSync(join(tmpdir(), 'orca-upstream-branch-delete-'))
    tempPaths.push(root)
    const repoPath = join(root, 'repo')
    const originPath = join(root, 'origin.git')
    const noGlobalConfig = join(root, 'no-global-gitconfig')
    vi.stubEnv('GIT_CONFIG_GLOBAL', noGlobalConfig)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    const env = { ...process.env, HOME: root }
    const gitIn = (cwd: string, ...args: string[]): string =>
      execFileSync('git', args, { cwd, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] })
    const git = (...args: string[]): string => gitIn(repoPath, ...args)
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', originPath], { env })
    execFileSync('git', ['init', '-q', '-b', 'main', repoPath], { env })
    git('config', 'user.name', 'Orca Test')
    git('config', 'user.email', 'orca@example.test')
    git('config', 'commit.gpgSign', 'false')
    git('commit', '-q', '--allow-empty', '-m', 'init')
    git('remote', 'add', 'origin', originPath)
    git('push', '-q', '-u', 'origin', 'main')
    const originHeads = (): string => gitIn(originPath, 'for-each-ref', '--format=%(refname)')
    return { repoPath, git, originHeads, originPath }
  }

  it('deletes the merged branch upstream and reports a second delete as already done', async () => {
    const { repoPath, git, originHeads } = createRepoWithOrigin()
    git('switch', '-q', '-c', 'feature')
    git('commit', '-q', '--allow-empty', '-m', 'feature')
    git('push', '-q', '-u', 'origin', 'feature')

    await expect(
      gitDeleteUpstreamBranch(repoPath, { localBranch: 'feature', baseBranch: 'main' })
    ).resolves.toEqual({ status: 'deleted', remoteName: 'origin', branchName: 'feature' })
    expect(originHeads()).toBe('refs/heads/main\n')

    git('update-ref', 'refs/remotes/origin/feature', 'HEAD')
    await expect(gitDeleteUpstreamBranch(repoPath, { localBranch: 'feature' })).resolves.toEqual({
      status: 'already-deleted',
      remoteName: 'origin',
      branchName: 'feature'
    })
  })

  it('keeps a non-default upstream when the review target is unknown', async () => {
    const { repoPath, git, originHeads } = createRepoWithOrigin()
    git('switch', '-q', '-c', 'feature')
    git('push', '-q', '-u', 'origin', 'feature:release')
    await expect(
      gitDeleteUpstreamBranch(repoPath, { localBranch: 'feature', upstreamName: 'origin/release' })
    ).rejects.toThrow('review target')
    expect(originHeads()).toContain('refs/heads/release')
  })

  it('never deletes the base branch a legacy branch still tracks', async () => {
    const { repoPath, git, originHeads } = createRepoWithOrigin()
    git('switch', '-q', '-c', 'feature', '--track', 'origin/main')

    await expect(
      gitDeleteUpstreamBranch(repoPath, {
        localBranch: 'feature',
        upstreamName: 'origin/main',
        baseBranch: 'main'
      })
    ).rejects.toThrow('base branch')
    expect(originHeads()).toBe('refs/heads/main\n')
  })

  it('protects the live remote default branch even when the local origin/HEAD is stale', async () => {
    const { repoPath, git, originHeads, originPath } = createRepoWithOrigin()
    git('push', '-q', 'origin', 'main:develop')
    execFileSync('git', ['-C', originPath, 'symbolic-ref', 'HEAD', 'refs/heads/develop'])
    git('fetch', '-q', 'origin')
    git('switch', '-q', '-c', 'feature', '--track', 'origin/develop')

    await expect(
      gitDeleteUpstreamBranch(repoPath, {
        localBranch: 'feature',
        upstreamName: 'origin/develop',
        baseBranch: 'release'
      })
    ).rejects.toThrow('base branch')
    expect(originHeads()).toBe('refs/heads/develop\nrefs/heads/main\n')
  })

  it('refuses when the remote pushes to a different URL than it fetches from', async () => {
    const { repoPath, git, originHeads } = createRepoWithOrigin()
    git('switch', '-q', '-c', 'feature')
    git('push', '-q', '-u', 'origin', 'feature')
    git('remote', 'set-url', '--push', 'origin', join(repoPath, '..', 'elsewhere.git'))

    await expect(gitDeleteUpstreamBranch(repoPath, { localBranch: 'feature' })).rejects.toThrow(
      'different URL'
    )
    expect(originHeads()).toBe('refs/heads/feature\nrefs/heads/main\n')
  })

  it('reports already-deleted on a retry after fetch --prune removed the tracking ref', async () => {
    const { repoPath, git, originHeads } = createRepoWithOrigin()
    git('switch', '-q', '-c', 'feature')
    git('push', '-q', '-u', 'origin', 'feature')
    await gitDeleteUpstreamBranch(repoPath, { localBranch: 'feature', baseBranch: 'main' })
    git('fetch', '-q', '--prune', 'origin')
    expect(git('config', 'branch.feature.merge').trim()).toBe('refs/heads/feature')

    await expect(gitDeleteUpstreamBranch(repoPath, { localBranch: 'feature' })).resolves.toEqual({
      status: 'already-deleted',
      remoteName: 'origin',
      branchName: 'feature'
    })
    expect(originHeads()).toBe('refs/heads/main\n')
  })

  it('refuses when the upstream is not the one the user confirmed', async () => {
    const { repoPath, git, originHeads } = createRepoWithOrigin()
    git('switch', '-q', '-c', 'feature')
    git('push', '-q', '-u', 'origin', 'feature:team/review')

    await expect(
      gitDeleteUpstreamBranch(repoPath, { localBranch: 'feature', baseBranch: 'main' })
    ).rejects.toThrow('upstream branch changed')
    expect(originHeads()).toBe('refs/heads/main\nrefs/heads/team/review\n')
  })

  it('keeps a remote branch that moved past the merged review', async () => {
    const { repoPath, git, originHeads } = createRepoWithOrigin()
    git('switch', '-q', '-c', 'feature')
    git('push', '-q', '-u', 'origin', 'feature')
    const reviewHeadSha = git('rev-parse', 'HEAD').trim()
    git('commit', '-q', '--allow-empty', '-m', 'late work')
    git('push', '-q', 'origin', 'feature')
    const request = { localBranch: 'feature', baseBranch: 'main' }

    await expect(gitDeleteUpstreamBranch(repoPath, { ...request, reviewHeadSha })).rejects.toThrow(
      'changed after the review'
    )
    expect(originHeads()).toBe('refs/heads/feature\nrefs/heads/main\n')

    const newHead = git('rev-parse', '--short=12', 'HEAD').trim()
    await expect(
      gitDeleteUpstreamBranch(repoPath, { ...request, reviewHeadSha: newHead })
    ).resolves.toMatchObject({ status: 'deleted' })
  })

  it('refuses a remote that pushes to more than one URL', async () => {
    const { repoPath, git, originHeads, originPath } = createRepoWithOrigin()
    const secondPath = join(repoPath, '..', 'second.git')
    execFileSync('git', ['clone', '-q', '--bare', originPath, secondPath])
    git('switch', '-q', '-c', 'feature')
    git('push', '-q', '-u', 'origin', 'feature')
    git('push', '-q', secondPath, 'feature')
    // Matching fetch and push lists: [origin, second] for both.
    git('remote', 'set-url', '--add', 'origin', secondPath)
    const secondHeads = (): string =>
      execFileSync('git', ['-C', secondPath, 'for-each-ref', '--format=%(refname)'], {
        encoding: 'utf8'
      })

    await expect(gitDeleteUpstreamBranch(repoPath, { localBranch: 'feature' })).rejects.toThrow(
      'more than one URL'
    )
    expect(originHeads()).toBe('refs/heads/feature\nrefs/heads/main\n')
    expect(secondHeads()).toBe('refs/heads/feature\nrefs/heads/main\n')
  })

  it('refuses when the checked-out branch is not the one the caller saw', async () => {
    const { repoPath, git, originHeads } = createRepoWithOrigin()
    git('switch', '-q', '-c', 'feature')
    git('push', '-q', '-u', 'origin', 'feature')
    git('switch', '-q', 'main')

    await expect(gitDeleteUpstreamBranch(repoPath, { localBranch: 'feature' })).rejects.toThrow(
      'checked-out branch changed'
    )
    expect(originHeads()).toBe('refs/heads/feature\nrefs/heads/main\n')
  })
})
