import { expect, it } from 'vitest'
import { ReviewerTeamOrganizationError, reviewerUpdateArgs } from './pr-reviewers'

const repo = { owner: 'Acme', repo: 'app' }

it('sends people and same-organization teams in one JSON request, teams by bare slug', () => {
  expect(reviewerUpdateArgs(repo, 7, ['maya-chen', 'acme/web-core'], 'add')).toEqual({
    args: ['api', '-X', 'POST', 'repos/Acme/app/pulls/7/requested_reviewers', '--input', '-'],
    stdin: '{"reviewers":["maya-chen"],"team_reviewers":["web-core"]}'
  })
  // Removing only a team still names an (empty) people list, which DELETE requires.
  expect(reviewerUpdateArgs(repo, 7, ['acme/web-core'], 'remove')).toEqual({
    args: ['api', '-X', 'DELETE', 'repos/Acme/app/pulls/7/requested_reviewers', '--input', '-'],
    stdin: '{"reviewers":[],"team_reviewers":["web-core"]}'
  })
})

it('refuses a team from another organization instead of sending it', () => {
  expect(() => reviewerUpdateArgs(repo, 7, ['maya-chen', 'other-org/web'], 'add')).toThrow(
    ReviewerTeamOrganizationError
  )
})

it('keeps free-form input on the gh pr edit path', () => {
  expect(reviewerUpdateArgs(repo, 7, ['@copilot'], 'add')).toEqual({
    args: ['pr', 'edit', '7', '--add-reviewer', '@copilot', '--repo', 'Acme/app']
  })
})
