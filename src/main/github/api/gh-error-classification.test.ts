import { describe, expect, it } from 'vitest'
import { classifyPullRequestUpdateError } from './gh-error-classification'

describe('classifyPullRequestUpdateError', () => {
  it.each([
    'acme/app#12 (Fix request timeout (again))',
    'acme/app#12 (Add a rate limit to the API)',
    'acme/app#12 (Handle HTTP 404 from the CDN)',
    'acme/network-tools#12 (Tidy the README)'
  ])('ignores the words gh quotes from %s', (pullRequest) => {
    const stderr = `X Pull request ${pullRequest} can't be closed because it was already merged`
    expect(classifyPullRequestUpdateError(`${stderr}\n`)).toMatchObject({
      type: 'unknown',
      detail: stderr
    })
  })

  it('still reads a timeout that gh itself reports', () => {
    expect(classifyPullRequestUpdateError('Post https://api.github.com: timeout').type).toBe(
      'network_error'
    )
  })
})
