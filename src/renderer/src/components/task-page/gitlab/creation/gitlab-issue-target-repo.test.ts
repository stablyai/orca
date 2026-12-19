import { describe, expect, it } from 'vitest'
import { getRepoHostIdentity } from '../../../../../../shared/repository/repo-host-identity'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { pickGitLabIssueTargetRepo } from './gitlab-issue-target-repo'

const localTwin: Repo = {
  id: 'repo-1',
  path: '/local/app',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 0,
  executionHostId: 'local'
}
const runtimeTwin: Repo = { ...localTwin, path: '/remote/app', executionHostId: 'runtime:box' }

describe('pickGitLabIssueTargetRepo', () => {
  it('keeps same-id twins apart by host', () => {
    const repos = [localTwin, runtimeTwin]
    expect(
      pickGitLabIssueTargetRepo(repos, [{ repoId: 'repo-1', repoHostId: 'runtime:box' }], null)
    ).toBe(runtimeTwin)
    expect(pickGitLabIssueTargetRepo(repos, [], getRepoHostIdentity(runtimeTwin))).toBe(runtimeTwin)
  })
})
