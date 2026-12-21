import { describe, expect, it } from 'vitest'
import {
  mapAtomGitMergeable,
  mapAtomGitPullRequest,
  mapAtomGitPullRequestState
} from './pull-request-mappers'

describe('mapAtomGitPullRequestState', () => {
  it('reports merged by merged_at before the state string', () => {
    expect(
      mapAtomGitPullRequestState({ state: 'closed', merged_at: '2026-01-01T00:00:00+08:00' })
    ).toBe('merged')
  })

  it('maps opened/open to open and closed to closed', () => {
    expect(mapAtomGitPullRequestState({ state: 'opened', merged_at: null })).toBe('open')
    expect(mapAtomGitPullRequestState({ state: 'open', merged_at: null })).toBe('open')
    expect(mapAtomGitPullRequestState({ state: 'closed', merged_at: null })).toBe('closed')
    expect(mapAtomGitPullRequestState({ state: 'opened', merged_at: null, draft: true })).toBe(
      'draft'
    )
  })
})

describe('mapAtomGitMergeable', () => {
  it('stays unknown: the read payload has no mergeable field', () => {
    expect(mapAtomGitMergeable()).toBe('UNKNOWN')
  })
})

describe('mapAtomGitPullRequest', () => {
  it('maps a complete pull request', () => {
    const info = mapAtomGitPullRequest(
      {
        number: 12,
        title: 'feat: add adapter',
        state: 'opened',
        html_url: 'https://atomgit.com/JaneConan/demo/pulls/12',
        updated_at: '2026-12-21T10:00:00+08:00',
        head: { ref: 'feat/adapter', sha: 'abc123' }
      },
      'neutral'
    )
    expect(info).toEqual({
      number: 12,
      title: 'feat: add adapter',
      state: 'open',
      url: 'https://atomgit.com/JaneConan/demo/pulls/12',
      status: 'neutral',
      updatedAt: '2026-12-21T10:00:00+08:00',
      mergeable: 'UNKNOWN',
      headSha: 'abc123'
    })
  })

  it('returns null without number, title or url', () => {
    expect(mapAtomGitPullRequest({ number: 1 }, 'neutral')).toBeNull()
    expect(mapAtomGitPullRequest({ number: 1, title: 't', html_url: null }, 'neutral')).toBeNull()
  })
})
