import { expect, it } from 'vitest'
import { mapGiteaPullRequest, type RawGiteaPullRequest } from './pull-request-mappers'

it('does not report a Gitea draft pull request as conflicting', () => {
  const draft: RawGiteaPullRequest = {
    number: 7,
    title: 'WIP: Add search',
    state: 'open',
    html_url: 'https://gitea.example/team/repo/pulls/7',
    updated_at: '2026-12-01T10:00:00Z',
    merged: false,
    draft: true,
    mergeable: false,
    head: { ref: 'search', label: 'search', sha: 'abc123', repo: { full_name: 'team/repo' } },
    base: { repo: { full_name: 'team/repo' } }
  }

  expect(mapGiteaPullRequest(draft, 'neutral')).toMatchObject({
    state: 'draft',
    mergeable: 'UNKNOWN'
  })
  expect(mapGiteaPullRequest({ ...draft, draft: false }, 'neutral')).toMatchObject({
    state: 'open',
    mergeable: 'CONFLICTING'
  })
})
