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

it('builds HTTPS origins for SSH remotes on visualstudio.com hosts', () => {
  const expected = {
    host: 'acme.visualstudio.com',
    organization: 'acme',
    project: 'platform',
    repository: 'web-app',
    apiBaseUrl: 'https://acme.visualstudio.com/platform',
    webBaseUrl: 'https://acme.visualstudio.com/platform/_git/web-app'
  }
  expect(
    parseAzureDevOpsRepoRef('ssh://acme@acme.visualstudio.com:22/platform/_git/web-app')
  ).toEqual(expected)
  expect(
    parseAzureDevOpsRepoRef('git+ssh://acme@acme.visualstudio.com:22/platform/_git/web-app')
  ).toEqual(expected)
  expect(
    parseAzureDevOpsRepoRef(
      'ssh://acme@acme.visualstudio.com:22/DefaultCollection/platform/_git/web-app'
    )
  ).toEqual({
    ...expected,
    apiBaseUrl: 'https://acme.visualstudio.com/DefaultCollection/platform',
    webBaseUrl: 'https://acme.visualstudio.com/DefaultCollection/platform/_git/web-app'
  })
})

it('parses Azure DevOps SCP SSH remotes with spaces in project or repository names', async () => {
  const spacedCloudRef = {
    host: 'dev.azure.com',
    organization: 'acme',
    project: 'My Project',
    repository: 'Web App',
    apiBaseUrl: 'https://dev.azure.com/acme/My%20Project',
    webBaseUrl: 'https://dev.azure.com/acme/My%20Project/_git/Web%20App'
  }

  expect(parseAzureDevOpsRepoRef('git@ssh.dev.azure.com:v3/acme/My Project/Web App')).toEqual(
    spacedCloudRef
  )
  expect(parseAzureDevOpsRepoRef('git@ssh.dev.azure.com:v3/acme/My Project/Web App.git')).toEqual(
    spacedCloudRef
  )
  expect(parseAzureDevOpsRepoRef('git@[ssh.dev.azure.com:22]:v3/acme/My Project/Web App')).toEqual(
    spacedCloudRef
  )
  expect(
    await resolveAzureDevOpsRepoRef('git@[ADO-Work:22]:v3/acme/My Project/Web App', {
      repoPath: '/repo',
      wslDistro: 'Ubuntu'
    })
  ).toEqual(spacedCloudRef)
  expect(
    parseAzureDevOpsRepoRef('acme@vs-ssh.visualstudio.com:v3/acme/My Project/Web App')
  ).toEqual({
    host: 'acme.visualstudio.com',
    organization: 'acme',
    project: 'My Project',
    repository: 'Web App',
    apiBaseUrl: 'https://acme.visualstudio.com/My%20Project',
    webBaseUrl: 'https://acme.visualstudio.com/My%20Project/_git/Web%20App'
  })
  expect(
    await resolveAzureDevOpsRepoRef('git@ADO-Work:v3/acme/My Project/Web App', {
      repoPath: '/repo',
      wslDistro: 'Ubuntu'
    })
  ).toEqual(spacedCloudRef)

  for (const invalid of [
    'git@ssh.dev.azure.com:v3/acme/My Project/Web App?foo=1',
    'git@ssh.dev.azure.com:v3/acme/My Project/Web App#frag',
    'git@ssh.dev.azure.com:v3/acme/My Project/Web App\nextra',
    'git@ssh.dev.azure.com:v3/acme/My\vProject/Web App',
    'git@github.com:v3/acme/My Project/Web App'
  ]) {
    expect(parseAzureDevOpsRepoRef(invalid), invalid).toBeNull()
  }
})

it('skips _full and _optimized segments in Azure DevOps limited-refs clone URLs', () => {
  expect(
    parseAzureDevOpsRepoRef('https://contoso.visualstudio.com/Project/_git/_full/Repo')
  ).toEqual({
    host: 'contoso.visualstudio.com',
    organization: 'contoso',
    project: 'Project',
    repository: 'Repo',
    apiBaseUrl: 'https://contoso.visualstudio.com/Project',
    webBaseUrl: 'https://contoso.visualstudio.com/Project/_git/Repo'
  })
  expect(parseAzureDevOpsRepoRef('https://dev.azure.com/contoso/_git/_full/Repo')).toEqual({
    host: 'dev.azure.com',
    organization: 'contoso',
    project: 'Repo',
    repository: 'Repo',
    apiBaseUrl: 'https://dev.azure.com/contoso/Repo',
    webBaseUrl: 'https://dev.azure.com/contoso/Repo/_git/Repo'
  })
  expect(
    parseAzureDevOpsRepoRef('git@ssh.dev.azure.com:v3/contoso/Project/_optimized/Repo')
  ).toEqual({
    host: 'dev.azure.com',
    organization: 'contoso',
    project: 'Project',
    repository: 'Repo',
    apiBaseUrl: 'https://dev.azure.com/contoso/Project',
    webBaseUrl: 'https://dev.azure.com/contoso/Project/_git/Repo'
  })
  expect(parseAzureDevOpsRepoRef('https://dev.azure.com/contoso/Project/_git/_full')).toEqual({
    host: 'dev.azure.com',
    organization: 'contoso',
    project: 'Project',
    repository: '_full',
    apiBaseUrl: 'https://dev.azure.com/contoso/Project',
    webBaseUrl: 'https://dev.azure.com/contoso/Project/_git/_full'
  })
  expect(
    parseAzureDevOpsRepoRef('https://dev.azure.com/contoso/Project/_git/_full/pullrequest/42')
  ).toBeNull()
})
