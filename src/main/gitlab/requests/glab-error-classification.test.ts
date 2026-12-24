import { describe, expect, it } from 'vitest'
import {
  classifyGlabError,
  classifyJobLogError,
  classifyListFetchError
} from './glab-error-classification'

const TOKEN_REJECTED =
  'GitLab rejected the request (HTTP 401). Your glab token may be expired, revoked or missing; run `glab auth login` or update GITLAB_TOKEN.'

describe('glab error classification', () => {
  it.each([
    'glab: HTTP 401',
    'glab: 401 Unauthorized (HTTP 401)',
    'GET https://gitlab.network.corp/api/v4/projects/infra%2Fnetwork-timeout/merge_requests: 401 {message: 401 Unauthorized}',
    'GET https://gitlab.example.com/api/v4/projects/team%2Fforbidden-city/merge_requests: 401 {message: 401 Unauthorized}',
    'glab: HTTP 401: {"error":"invalid_token","error_description":"Token is expired. You can either do re-authorization or token refresh."}',
    '401 {error: invalid_token}, {error_description: Token is expired. You can either do re-authorization or token refresh.}'
  ])('explains a rejected token on list banners: %s', (stderr) => {
    expect(classifyListFetchError(new Error(stderr), 'merge requests')).toEqual({
      type: 'permission_denied',
      message: TOKEN_REJECTED
    })
  })

  it('keeps the localized failure codes for 401s on edits and job logs', () => {
    expect(classifyGlabError('glab: HTTP 401')).toMatchObject({
      type: 'unknown',
      code: 'issueUpdateFailed',
      detail: 'glab: HTTP 401'
    })
    expect(classifyJobLogError('glab: HTTP 401')).toMatchObject({
      type: 'unknown',
      code: 'gitlab.jobLogFailed',
      detail: 'glab: HTTP 401'
    })
  })

  it('reads the 429 body glab prints with exit 0 as a rate limit, but not a bare 429 port', () => {
    const kind = (message: string) =>
      classifyListFetchError(new Error(message), 'merge requests').type
    expect(kind('GitLab returned an error: 429 Too Many Requests')).toBe('rate_limited')
    expect(kind('dial tcp 10.0.0.1:429: connect: connection refused')).not.toBe('rate_limited')
  })

  it('keeps a network failure whose URL has port 401 as a network error', () => {
    expect(
      classifyListFetchError(
        new Error(
          'Get "https://gitlab.example.com:401/api/v4/user": dial tcp: lookup gitlab.example.com: no such host'
        )
      ).type
    ).toBe('network_error')
  })

  it('names the listed items in list failures', () => {
    expect(classifyListFetchError(new Error('glab: boom'), 'merge requests').message).toBe(
      'Failed to load merge requests: glab: boom'
    )
    expect(classifyListFetchError(new Error('glab: HTTP 403'), 'merge requests').message).toBe(
      "You don't have permission to read merge requests for this project. Check your GitLab token scopes."
    )
    expect(classifyListFetchError(new Error('glab: boom')).message).toBe(
      'Failed to load issues: glab: boom'
    )
  })
})
