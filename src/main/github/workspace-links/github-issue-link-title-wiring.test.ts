import { expect, it } from 'vitest'
import { parseGitHubIssueLinkUrl, sameIssueUrl } from './github-issue-link-title-wiring'

it('normalizes www.github.com and trailing slashes when parsing issue link URLs', () => {
  expect(parseGitHubIssueLinkUrl('https://www.github.com/StablyAI/Orca/issues/42/')).toEqual({
    owner: 'StablyAI',
    repo: 'Orca',
    number: 42,
    host: 'github.com'
  })

  expect(parseGitHubIssueLinkUrl('https://www.enterprise.local/acme/app/issues/7')).toEqual({
    owner: 'acme',
    repo: 'app',
    number: 7,
    host: 'www.enterprise.local'
  })
})

it('treats www.github.com and github.com issue URLs as the same issue', () => {
  expect(
    sameIssueUrl(
      'https://github.com/StablyAI/Orca/issues/42',
      'https://www.github.com/stablyai/orca/issues/42/'
    )
  ).toBe(true)

  expect(
    sameIssueUrl(
      'https://github.com/StablyAI/Orca/issues/42',
      'https://enterprise.local/StablyAI/Orca/issues/42'
    )
  ).toBe(false)
})
