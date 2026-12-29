import { expect, it, vi } from 'vitest'
import {
  getAzureDevOpsRepoRef,
  parseAzureDevOpsRepoRef,
  resolveAzureDevOpsRepoRef
} from './repository-ref'

vi.mock('../git/remotes/remote-url-probe', () => ({
  readRemoteUrl: async () => 'git@ADO-Work:v3/acme/platform/web-app.git'
}))
vi.mock('../github/repositories/github-ssh-host-alias-resolution', () => ({
  resolveSshConfigHostname: async (host: string, context: { wslDistro?: string }) => {
    if (context.wslDistro !== 'Ubuntu') {
      return { hostname: host }
    }
    if (host === 'ADO-Legacy') {
      return { hostname: 'vs-ssh.visualstudio.com' }
    }
    const aliased = ['ADO-Work', 'C', 'ado-web', 'github.com'].includes(host)
    return { hostname: aliased ? 'ssh.dev.azure.com' : host }
  }
}))

const cloudRef = {
  host: 'dev.azure.com',
  organization: 'acme',
  project: 'platform',
  repository: 'web-app',
  apiBaseUrl: 'https://dev.azure.com/acme/platform',
  webBaseUrl: 'https://dev.azure.com/acme/platform/_git/web-app'
}

it('resolves case-sensitive SSH aliases only for eligible Azure DevOps remotes', async () => {
  const context = { repoPath: '/repo', wslDistro: 'Ubuntu' }
  expect(await getAzureDevOpsRepoRef('/repo', null, { wslDistro: 'Ubuntu' })).toEqual(cloudRef)
  expect(
    await resolveAzureDevOpsRepoRef('ssh://acme@ADO-Legacy:22/v3/acme/platform/web-app', context)
  ).toMatchObject({
    host: 'acme.visualstudio.com',
    apiBaseUrl: 'https://acme.visualstudio.com/platform'
  })
  for (const ineligible of [
    'https://ado-web/v3/acme/platform/web-app',
    'C:/v3/acme/platform/web-app',
    'git@github.com:v3/acme/platform/web-app',
    'file://ssh.dev.azure.com/v3/acme/platform/web-app'
  ]) {
    expect(await resolveAzureDevOpsRepoRef(ineligible, context), ineligible).toBeNull()
  }
})

it('reads a _git path on the dev.azure.com SSH host', () => {
  expect(parseAzureDevOpsRepoRef('ssh://git@dev.azure.com/acme/platform/_git/web-app')).toEqual(
    cloudRef
  )
})
