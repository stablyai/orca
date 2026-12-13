import { expect, it } from 'vitest'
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
