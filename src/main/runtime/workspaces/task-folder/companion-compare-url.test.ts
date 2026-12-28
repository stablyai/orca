import { expect, it } from 'vitest'
import { buildComparePrUrl } from './companion-compare-url'

it('builds a compare PR URL for Azure DevOps SCP SSH remotes with spaces', () => {
  expect(
    buildComparePrUrl('git@ssh.dev.azure.com:v3/myorg/My Project/My Repo', 'feature/test')
  ).toBe(
    'https://dev.azure.com/myorg/My%20Project/_git/My%20Repo/pullrequestcreate?sourceRef=feature%2Ftest'
  )

  expect(
    buildComparePrUrl('git@vs-ssh.visualstudio.com:v3/myorg/My Project/My Repo', 'feature/test')
  ).toBe(
    'https://myorg.visualstudio.com/My%20Project/_git/My%20Repo/pullrequestcreate?sourceRef=feature%2Ftest'
  )

  expect(buildComparePrUrl('git@github.com:owner/repo extra', 'feature/test')).toBeNull()
})
