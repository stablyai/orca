import { describe, expect, it } from 'vitest'
import { classifyGhError } from './gh-error-classification'

describe('classifyGhError', () => {
  it('classifies HTTP 429 and abuse/Retry-After 403 responses as rate_limited instead of unknown or permission_denied', () => {
    expect(classifyGhError('gh: Too Many Requests (HTTP 429)').type).toBe('rate_limited')
    expect(
      classifyGhError(
        'gh: You have triggered an abuse detection mechanism. Please wait a few minutes before you try again. (HTTP 403)'
      ).type
    ).toBe('rate_limited')
    expect(classifyGhError('gh: HTTP 403 Forbidden (Retry-After: 60)').type).toBe('rate_limited')
  })

  it('classifies gh Go-client transport errors as network_error without matching bare "network" in repo names', () => {
    expect(
      classifyGhError(
        'Get "https://api.github.com/repos/acme/app/issues": dial tcp 140.82.114.6:443: connect: connection refused'
      ).type
    ).toBe('network_error')
    expect(
      classifyGhError('read tcp 10.0.0.2:54321->140.82.114.6:443: read: connection reset by peer')
        .type
    ).toBe('network_error')
    expect(classifyGhError('gh: could not edit acme/network-sdk#12: state locked').type).toBe(
      'unknown'
    )
  })

  it('preserves plain 403 permission_denied and 404 not_found classification', () => {
    expect(classifyGhError('gh: Resource not accessible by integration (HTTP 403)').type).toBe(
      'permission_denied'
    )
    expect(classifyGhError('gh: Not Found (HTTP 404) for repos/acme/timeout-service').type).toBe(
      'not_found'
    )
  })
})
