import { describe, expect, it } from 'vitest'
import {
  filterGitHubProjectRowsForRepos,
  findRepoForGitHubProjectRepository
} from './github-project-repo-match'

const upstream = { owner: 'stablyai', repo: 'orca' }
const local = { id: 'local', path: '/code/orca', displayName: 'orca', addedAt: 2 }
const ssh = {
  id: 'ssh',
  path: '/home/me/orca',
  displayName: 'orca',
  connectionId: 'server',
  addedAt: 1
}
const upstreamRow = { itemType: 'ISSUE', content: { repository: 'stablyai/orca' } }
const forkRow = { itemType: 'ISSUE', content: { repository: 'me/orca' } }

// Start work opens in the matched repo, so a wrong pick puts the work in the wrong checkout.
describe('project row repo match', () => {
  const twinSlugs = {
    local: { path: local.path, repository: upstream },
    ssh: { path: ssh.path, repository: upstream }
  }

  it('keeps a row its local and SSH clones both claim, on the selected clone or else the local one', () => {
    const repos = [ssh, local]
    const pick = (selected: string[]) =>
      findRepoForGitHubProjectRepository(
        'stablyai/orca',
        repos,
        twinSlugs,
        undefined,
        new Set(selected)
      )

    expect(filterGitHubProjectRowsForRepos([upstreamRow], repos, twinSlugs)).toEqual([upstreamRow])
    expect(pick([])).toBe(local)
    expect(pick(['ssh'])).toBe(ssh)
  })

  it.each([
    { older: 'fork', forkAddedAt: 1, cloneAddedAt: 2 },
    { older: 'upstream clone', forkAddedAt: 2, cloneAddedAt: 1 }
  ])('keeps fork and upstream rows on their own repos when the $older is older', (ages) => {
    const fork = {
      id: 'fork',
      path: '/code/fork',
      displayName: 'fork',
      upstream,
      addedAt: ages.forkAddedAt
    }
    const clone = { ...ssh, id: 'clone', upstream, addedAt: ages.cloneAddedAt }
    const repos = [fork, clone]
    const slugs = {
      fork: { path: fork.path, repository: { owner: 'me', repo: 'orca' } },
      clone: { path: clone.path, repository: upstream }
    }

    expect(filterGitHubProjectRowsForRepos([upstreamRow, forkRow], repos, slugs)).toEqual([
      upstreamRow,
      forkRow
    ])
    expect(findRepoForGitHubProjectRepository('stablyai/orca', repos, slugs)).toBe(clone)
    expect(findRepoForGitHubProjectRepository('me/orca', repos, slugs)).toBe(fork)
  })

  it('uses the local clone while the lookup of the selected SSH clone failed', () => {
    const slugs = {
      local: twinSlugs.local,
      ssh: { path: ssh.path, repository: null, failed: true }
    }

    expect(
      findRepoForGitHubProjectRepository(
        'stablyai/orca',
        [ssh, local],
        slugs,
        undefined,
        new Set(['ssh'])
      )
    ).toBe(local)
  })
})
