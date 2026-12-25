import { expect, it, vi } from 'vitest'
import { parseAzureDevOpsRepoRef } from './repository-ref'

it.each([
  [
    'https://fabrikam@dev.azure.com/fabrikam/_git/My%20App',
    'https://dev.azure.com/fabrikam/My%20App'
  ],
  ['https://fabrikam.visualstudio.com/_git/App', 'https://fabrikam.visualstudio.com/App'],
  [
    'https://fabrikam.visualstudio.com/DefaultCollection/_git/App',
    'https://fabrikam.visualstudio.com/DefaultCollection/App'
  ]
])('resolves the project of %s', (remoteUrl, apiBaseUrl) => {
  expect(parseAzureDevOpsRepoRef(remoteUrl)?.apiBaseUrl).toBe(apiBaseUrl)
})

it('uses the configured collection for Git requests from an Azure Server SSH clone', () => {
  const remote = 'ssh://git@ssh.example.com:2222/tfs/Team/My%20Project/_git/App.git'
  try {
    vi.stubEnv('ORCA_AZURE_DEVOPS_API_BASE_URL', '')
    expect(parseAzureDevOpsRepoRef(remote)).toBeNull()
    vi.stubEnv('ORCA_AZURE_DEVOPS_API_BASE_URL', 'https://api.example.com/tfs/Team/')
    expect(parseAzureDevOpsRepoRef(remote)).toMatchObject({
      project: 'My Project',
      repository: 'App',
      apiBaseUrl: 'https://api.example.com/tfs/Team/My%20Project',
      webBaseUrl: 'https://api.example.com/tfs/Team/My%20Project/_git/App'
    })
  } finally {
    vi.unstubAllEnvs()
  }
})
