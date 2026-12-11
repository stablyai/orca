import { describe, expect, it } from 'vitest'
import { EnvironmentProviderError } from '../environment-providers/environment-provider-driver'
import { hostedCreateFailure } from './hosted-sandbox-recipe'

describe('Orca Cloud refusing a create for want of GitHub', () => {
  const notConnected = new EnvironmentProviderError('conflict', 'x', 'github_not_connected')

  it('says a project with several repositories needs GitHub connected, public repos included', () => {
    expect(hostedCreateFailure(notConnected, { multiRepo: true }).failure).toMatchObject({
      errorCode: 'cloudMultiRepoGithubNotConnected',
      error: expect.stringContaining('Connect GitHub to use a project with several repositories.')
    })
  })

  it('keeps the one-repo message for every other create', () => {
    expect(hostedCreateFailure(notConnected).failure?.errorCode).toBe('cloudGithubNotConnected')
  })
})
