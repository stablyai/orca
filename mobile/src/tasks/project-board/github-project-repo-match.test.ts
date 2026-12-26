import { expect, it } from 'vitest'
import {
  filterGitHubProjectRowsForRepos,
  findRepoForGitHubProjectRepository
} from './github-project-repo-match'

// Desktop lists a row that two repos claim; the phone used to hide every row of such a repo.
it('keeps a row two clones of its repository claim, and acts through the first', () => {
  const local = { id: 'local', path: '/code/orca', displayName: 'orca' }
  const ssh = { id: 'ssh', path: '/home/me/orca', displayName: 'orca' }
  const slugs = {
    local: { path: local.path, repository: { owner: 'stablyai', repo: 'orca' } },
    ssh: { path: ssh.path, repository: { owner: 'stablyai', repo: 'orca' } }
  }
  const row = { itemType: 'ISSUE', content: { repository: 'stablyai/orca' } }

  expect(filterGitHubProjectRowsForRepos([row], [local, ssh], slugs)).toEqual([row])
  expect(findRepoForGitHubProjectRepository('stablyai/orca', [local, ssh], slugs)).toBe(local)
})
