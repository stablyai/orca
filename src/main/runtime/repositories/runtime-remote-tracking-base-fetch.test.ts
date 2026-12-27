import { describe, expect, it } from 'vitest'
import { missingRemoteTrackingBaseError } from './runtime-remote-tracking-base-fetch'

describe('missingRemoteTrackingBaseError', () => {
  const message = (
    failure: { cause: 'auth' | 'network' | 'timeout' | 'other'; reason: string } | undefined,
    errorKind: 'git_error' | 'missing_remote_ref' = 'git_error'
  ) =>
    missingRemoteTrackingBaseError(
      { ok: false, errorKind, ...(failure ? { failure } : {}) },
      'origin/main',
      'origin'
    ).message

  it('names the actual fetch failure instead of always blaming the network', () => {
    expect(message({ cause: 'auth', reason: 'fatal: Authentication failed for https://example.com/repo' })).toBe(
      'Could not refresh base ref "origin/main" from "origin". Check your Git credentials for origin.'
    )
    expect(message({ cause: 'network', reason: 'fatal: unable to access' })).toBe(
      'Could not refresh base ref "origin/main" from "origin". Check your network connection.'
    )
    expect(message({ cause: 'other', reason: 'fatal: something else' })).toBe(
      'Could not refresh base ref "origin/main" from "origin". Git said: fatal: something else'
    )
  })

  it('keeps the missing-branch wording', () => {
    expect(message(undefined, 'missing_remote_ref')).toBe(
      'Base ref "origin/main" was not found after fetching.'
    )
  })
})
