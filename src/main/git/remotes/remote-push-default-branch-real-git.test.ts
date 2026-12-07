import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { createForkLayout } from '../../../shared/git/remotes/fork-layout-real-git.test-fixture'
import { gitPush } from './remote'

describe('Push on a branch cut from upstream/main, against real Git', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  function createFeatCutFromUpstreamMain(maintainerCommitFetched: boolean) {
    const layout = createForkLayout(tempPaths)
    const { git, commit } = layout
    git('switch', '--quiet', '-c', 'feat', 'upstream/main')
    const featTip = commit('add login')
    const upstreamMainTip = git('rev-parse', 'upstream/main').trim()
    if (!maintainerCommitFetched) {
      return { ...layout, featTip, upstreamMainTip }
    }
    const maintainerTip = git(
      'commit-tree',
      'upstream/main^{tree}',
      '-p',
      'upstream/main',
      '-m',
      'maintainer work'
    ).trim()
    git('push', '--quiet', 'upstream', `${maintainerTip}:refs/heads/main`)
    git('fetch', '--quiet', 'upstream')
    return { ...layout, featTip, upstreamMainTip: maintainerTip }
  }

  it.each([
    { name: 'Push', forceWithLease: false },
    // --force-with-lease passes here because the fetched upstream/main matches the remote.
    { name: 'Force Push', forceWithLease: true }
  ])(
    '$name publishes the branch to origin and leaves upstream main alone',
    async ({ forceWithLease }) => {
      const { repoPath, remoteBranchTip, featTip, upstreamMainTip } =
        createFeatCutFromUpstreamMain(forceWithLease)

      await gitPush(repoPath, false, undefined, { forceWithLease })

      expect(remoteBranchTip('upstream', 'main')).toBe(upstreamMainTip)
      expect(remoteBranchTip('upstream', 'feat')).toBeNull()
      expect(remoteBranchTip('origin', 'feat')).toBe(featTip)
    }
  )
})
