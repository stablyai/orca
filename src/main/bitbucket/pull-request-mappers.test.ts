import { expect, it } from 'vitest'
import { mapBitbucketPullRequest } from './pull-request-mappers'
import { keyedHostedReviewerVotes } from '../../shared/source-control/hosted-review/hosted-reviewer-vote-keys'

it('maps an open Bitbucket pull request with draft set to draft, keeping terminal states', () => {
  const raw = {
    id: 1,
    title: 'Draft change',
    state: 'OPEN',
    draft: true,
    links: { html: { href: 'https://bitbucket.org/team/repo/pull-requests/1' } }
  }
  expect(mapBitbucketPullRequest(raw, 'neutral')?.state).toBe('draft')
  expect(mapBitbucketPullRequest({ ...raw, state: 'MERGED' }, 'neutral')?.state).toBe('merged')
})

it('retains reviewer identities and gives duplicate anonymous votes distinct keys', () => {
  const votes =
    mapBitbucketPullRequest(
      {
        id: 7,
        title: 'Duplicate reviewers',
        links: { html: { href: 'https://bitbucket.org/example/demo/pull-requests/7' } },
        participants: [
          {
            role: 'REVIEWER',
            user: { uuid: '{alex}', account_id: 'ignored', display_name: 'Alex' }
          },
          { role: 'REVIEWER', user: { account_id: 'alex-2', display_name: 'Alex' } },
          { role: 'REVIEWER', user: { username: 'alex-3', display_name: 'Alex' } },
          { role: 'REVIEWER', user: { nickname: 'alex-4', display_name: 'Alex' } },
          { role: 'REVIEWER', user: { display_name: 'Alex' } },
          { role: 'REVIEWER', user: { display_name: 'Alex' } },
          { role: 'REVIEWER' },
          { role: 'REVIEWER' }
        ]
      },
      'neutral'
    )?.reviewerVotes ?? []
  expect(votes.map((vote) => vote.id)).toEqual([
    '{alex}',
    'account:alex-2',
    'username:alex-3',
    'nickname:alex-4',
    undefined,
    undefined,
    undefined,
    undefined
  ])
  const keys = keyedHostedReviewerVotes(votes).map(({ key }) => key)
  expect(keys).toHaveLength(8)
  expect(new Set(keys).size).toBe(8)
  const reversedKeys = keyedHostedReviewerVotes(votes.toReversed()).map(({ key }) => key)
  expect(reversedKeys.slice(4).toReversed()).toEqual(keys.slice(0, 4))
})

it('preserves individual votes and missing information without asserting merge requirements', () => {
  const raw = {
    id: 7,
    title: 'Workspace navigation',
    links: { html: { href: 'https://bitbucket.org/example/demo/pull-requests/7' } },
    destination: { branch: { name: ' release/next ' } }
  }
  const mapped = mapBitbucketPullRequest(
    {
      ...raw,
      participants: [
        { role: 'REVIEWER', approved: true, state: 'approved', user: { display_name: 'Alex' } },
        {
          role: 'REVIEWER',
          approved: false,
          state: 'changes_requested',
          user: { nickname: 'Sam' }
        },
        { role: 'REVIEWER', approved: false, user: { display_name: 'Taylor' } },
        { role: 'REVIEWER', user: { display_name: 'Robin' } },
        { role: 'PARTICIPANT', approved: false, user: { display_name: 'Observer' } }
      ]
    },
    'neutral'
  )
  expect(mapped).toMatchObject({
    baseRefName: 'release/next',
    mergeable: 'UNKNOWN',
    reviewerVotes: [
      { name: 'Alex', decision: 'approved' },
      { name: 'Sam', decision: 'changes_requested' },
      { name: 'Taylor', decision: 'pending' },
      { name: 'Robin', decision: 'unknown' }
    ]
  })
  expect(mapped).not.toHaveProperty('reviewDecision')
  expect(mapBitbucketPullRequest(raw, 'neutral')).not.toHaveProperty('reviewerVotes')
  expect(mapBitbucketPullRequest({ ...raw, participants: null }, 'neutral')).not.toHaveProperty(
    'reviewerVotes'
  )
  expect(mapBitbucketPullRequest({ ...raw, participants: [] }, 'neutral')?.reviewerVotes).toEqual(
    []
  )
})
