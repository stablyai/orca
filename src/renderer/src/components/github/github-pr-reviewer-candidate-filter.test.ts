import { describe, expect, it } from 'vitest'
import type { GitHubAssignableUser } from '../../../../shared/github/pull-requests/pull-request-types'
import {
  filterGitHubPRReviewerCandidates,
  getGitHubPRReviewerQueryState
} from './github-pr-reviewer-candidate-filter'

function makeCandidate(login: string, name: string | null): GitHubAssignableUser {
  return {
    login,
    name,
    avatarUrl: `https://example.com/${login}.png`
  }
}

describe('filterGitHubPRReviewerCandidates', () => {
  it('finds a reviewer whose stored name is typed with the other accent spelling', () => {
    const nfcCandidate = makeCandidate('jgarcia', 'José'.normalize('NFC'))
    const nfdCandidate = makeCandidate('mgarcia', 'Renée'.normalize('NFD'))
    const candidates = [nfcCandidate, nfdCandidate]

    const nfdMatches = filterGitHubPRReviewerCandidates({
      candidates,
      queryState: getGitHubPRReviewerQueryState('josé'.normalize('NFD'))
    })
    expect(nfdMatches.map((user) => user.login)).toEqual(['jgarcia'])

    const nfcMatches = filterGitHubPRReviewerCandidates({
      candidates,
      queryState: getGitHubPRReviewerQueryState('renée'.normalize('NFC'))
    })
    expect(nfcMatches.map((user) => user.login)).toEqual(['mgarcia'])
  })

  it('keeps plain ASCII filtering and prefix ranking unchanged', () => {
    const alice = makeCandidate('alice', 'Alice Smith')
    const malcolm = makeCandidate('malcolm', 'Al Smith')
    const bob = makeCandidate('bob', 'Bob Jones')
    const candidates = [malcolm, bob, alice]

    expect(
      filterGitHubPRReviewerCandidates({
        candidates,
        queryState: getGitHubPRReviewerQueryState('')
      }).map((user) => user.login)
    ).toEqual(['alice', 'bob', 'malcolm'])

    expect(
      filterGitHubPRReviewerCandidates({
        candidates,
        queryState: getGitHubPRReviewerQueryState('@al')
      }).map((user) => user.login)
    ).toEqual(['alice', 'malcolm'])

    expect(
      filterGitHubPRReviewerCandidates({
        candidates,
        queryState: getGitHubPRReviewerQueryState('charlie')
      })
    ).toEqual([])
  })
})
