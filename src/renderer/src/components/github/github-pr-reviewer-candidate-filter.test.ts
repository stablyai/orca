import { describe, expect, it } from 'vitest'
import type { GitHubAssignableUser } from '../../../../shared/github/pull-requests/pull-request-types'
import {
  filterGitHubPRReviewerCandidates,
  getGitHubPRReviewerQueryState
} from './github-pr-reviewer-candidate-filter'

const reviewers: GitHubAssignableUser[] = [{ login: 'hubot', name: 'José Álvarez', avatarUrl: '' }]

describe('filterGitHubPRReviewerCandidates', () => {
  it('finds a profile name typed with decomposed accents on macOS', () => {
    const matches = filterGitHubPRReviewerCandidates({
      candidates: reviewers,
      queryState: getGitHubPRReviewerQueryState('José'.normalize('NFD'))
    })
    expect(matches.map((user) => user.login)).toEqual(['hubot'])
  })
})
