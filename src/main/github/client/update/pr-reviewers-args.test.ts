import { expect, it } from 'vitest'
import { ReviewerTeamOrganizationError, reviewerUpdateArgs } from './pr-reviewers'

const repo = { owner: 'Acme', repo: 'app' }

it('sends people and same-organization teams in one request, teams by bare slug', () => {
  expect(reviewerUpdateArgs(repo, 7, ['maya-chen', 'acme/web-core'], 'add')).toEqual([
    'api',
    '-X',
    'POST',
    'repos/Acme/app/pulls/7/requested_reviewers',
    '--raw-field',
    'reviewers[]=maya-chen',
    '--raw-field',
    'team_reviewers[]=web-core'
  ])
  expect(reviewerUpdateArgs(repo, 7, ['acme/web-core'], 'remove').slice(2)).toEqual([
    'DELETE',
    'repos/Acme/app/pulls/7/requested_reviewers',
    '--raw-field',
    'team_reviewers[]=web-core'
  ])
})

it('refuses a team from another organization instead of sending it', () => {
  expect(() => reviewerUpdateArgs(repo, 7, ['maya-chen', 'other-org/web'], 'add')).toThrow(
    ReviewerTeamOrganizationError
  )
})

it('keeps free-form input on the gh pr edit path', () => {
  expect(reviewerUpdateArgs(repo, 7, ['@copilot'], 'add')).toEqual([
    'pr',
    'edit',
    '7',
    '--add-reviewer',
    '@copilot',
    '--repo',
    'Acme/app'
  ])
})
