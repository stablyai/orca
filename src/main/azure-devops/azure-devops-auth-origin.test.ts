import { afterEach, assert, describe, expect, it, vi } from 'vitest'
import {
  azureDevOpsAuthHeadersForUrl,
  resolveAzureDevOpsGitApiBaseUrl
} from './azure-devops-api-request'
import { parseAzureDevOpsRepoRef } from './repository-ref'

describe('resolveAzureDevOpsGitApiBaseUrl', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('preserves the remote project on sibling overrides without disturbing proxy paths', () => {
    const repo = parseAzureDevOpsRepoRef('https://tfs.example/DefaultCollection/Beta/_git/web')
    assert(repo)
    vi.stubEnv('ORCA_AZURE_DEVOPS_API_BASE_URL', 'https://tfs.example/DefaultCollection/Alpha')
    expect(resolveAzureDevOpsGitApiBaseUrl(repo)).toBe('https://tfs.example/DefaultCollection/Beta')
    vi.stubEnv('ORCA_AZURE_DEVOPS_API_BASE_URL', 'https://tfs.example/gateway/ado/_apis/')
    expect(resolveAzureDevOpsGitApiBaseUrl(repo)).toBe('https://tfs.example/gateway/ado')
  })
})

describe('azureDevOpsAuthHeadersForUrl', () => {
  const cloudConfig = {
    apiBaseUrl: null,
    pat: 'secret-pat',
    accessToken: null,
    username: 'user'
  }

  it('attaches auth headers for dev.azure.com and *.visualstudio.com when apiBaseUrl is unset', () => {
    expect(
      azureDevOpsAuthHeadersForUrl('https://dev.azure.com/org/proj/_apis/git', cloudConfig)
    ).toHaveProperty('Authorization')
    expect(
      azureDevOpsAuthHeadersForUrl('https://org.visualstudio.com/proj/_apis/git', cloudConfig)
    ).toHaveProperty('Authorization')
  })

  it('omits auth headers for untrusted or non-HTTPS origins when apiBaseUrl is unset', () => {
    expect(
      azureDevOpsAuthHeadersForUrl('https://attacker.example/org/proj/_apis/git', cloudConfig)
    ).toEqual({})
    expect(
      azureDevOpsAuthHeadersForUrl('https://evil-dev.azure.com/org/proj/_apis/git', cloudConfig)
    ).toEqual({})
    expect(
      azureDevOpsAuthHeadersForUrl('http://dev.azure.com/org/proj/_apis/git', cloudConfig)
    ).toEqual({})
  })

  it('scopes auth headers to the configured apiBaseUrl origin for self-hosted servers', () => {
    const serverConfig = {
      apiBaseUrl: 'https://ado.corp.internal/tfs/DefaultCollection',
      pat: null,
      accessToken: 'oauth-token',
      username: null
    }
    expect(
      azureDevOpsAuthHeadersForUrl(
        'https://ado.corp.internal/tfs/DefaultCollection/proj/_apis/git',
        serverConfig
      )
    ).toEqual({ Authorization: 'Bearer oauth-token' })
    expect(
      azureDevOpsAuthHeadersForUrl('https://attacker.example/tfs/proj/_apis/git', serverConfig)
    ).toEqual({})
    expect(
      azureDevOpsAuthHeadersForUrl('https://dev.azure.com/org/proj/_apis/git', serverConfig)
    ).toEqual({})
  })
})
