import { expect, it, vi } from 'vitest'
import type * as AzureDevOpsApiRequest from './azure-devops-api-request'
import { readPushRepositoryIds } from './repository-lookup'
import {
  getAzureDevOpsRepoRef,
  parseAzureDevOpsRepoRef,
  resolveAzureDevOpsRepoRef
} from './repository-ref'

vi.mock('../git/remotes/remote-url-probe', () => ({
  readRemoteUrl: async () => 'git@ADO-Work:v3/acme/platform/web-app.git'
}))
vi.mock('../github/client/lookup/tracked-upstream-branch', () => ({
  getReviewBranchSource: async () => ({
    urls: ['ssh://git@ADO-Work:22/v3/acme/platform/fork-app.git']
  })
}))
vi.mock('../github/repositories/github-ssh-host-alias-resolution', () => ({
  resolveSshConfigHostname: async (host: string, context: { wslDistro?: string }) => ({
    hostname:
      context.wslDistro !== 'Ubuntu'
        ? host
        : host === 'ADO-Legacy'
          ? 'vs-ssh.visualstudio.com'
          : ['ADO-Work', 'C', 'ado-web', 'github.com'].includes(host)
            ? 'ssh.dev.azure.com'
            : host
  })
}))
vi.mock('./azure-devops-api-request', async (importOriginal) => {
  const actual = await importOriginal<typeof AzureDevOpsApiRequest>()
  return {
    ...actual,
    requestAzureDevOpsJson: async (repo: { apiBaseUrl: string; repository: string }) =>
      repo.apiBaseUrl === 'https://dev.azure.com/acme/platform' && repo.repository === 'fork-app'
        ? { id: 'fork-id' }
        : null
  }
})

it('resolves case-sensitive SSH aliases only for eligible Azure DevOps remotes', async () => {
  const context = { repoPath: '/repo', wslDistro: 'Ubuntu' }
  expect(await getAzureDevOpsRepoRef('/repo', null, { wslDistro: 'Ubuntu' })).toEqual({
    host: 'dev.azure.com',
    organization: 'acme',
    project: 'platform',
    repository: 'web-app',
    apiBaseUrl: 'https://dev.azure.com/acme/platform',
    webBaseUrl: 'https://dev.azure.com/acme/platform/_git/web-app'
  })
  expect(
    await resolveAzureDevOpsRepoRef('ssh://acme@ADO-Legacy:22/v3/acme/platform/web-app', context)
  ).toEqual({
    host: 'acme.visualstudio.com',
    organization: 'acme',
    project: 'platform',
    repository: 'web-app',
    apiBaseUrl: 'https://acme.visualstudio.com/platform',
    webBaseUrl: 'https://acme.visualstudio.com/platform/_git/web-app'
  })
  expect(
    await resolveAzureDevOpsRepoRef('git@ado-work:v3/acme/platform/web-app', context)
  ).toBeNull()
  expect(
    await resolveAzureDevOpsRepoRef('https://ado-web/v3/acme/platform/web-app', context)
  ).toBeNull()
  expect(await resolveAzureDevOpsRepoRef('C:/v3/acme/platform/web-app', context)).toBeNull()
  expect(
    await resolveAzureDevOpsRepoRef('git@github.com:v3/acme/platform/web-app', context)
  ).toBeNull()
  expect(
    await resolveAzureDevOpsRepoRef('file://ssh.dev.azure.com/v3/acme/platform/web-app', context)
  ).toBeNull()
  vi.stubEnv('ORCA_AZURE_DEVOPS_API_BASE_URL', 'https://ado.internal/v3')
  try {
    expect(parseAzureDevOpsRepoRef('ssh://git@ado.internal/v3/Project/_git/Repo')).toEqual({
      host: 'ado.internal',
      organization: null,
      project: 'Project',
      repository: 'Repo',
      apiBaseUrl: 'https://ado.internal/v3/Project',
      webBaseUrl: 'https://ado.internal/v3/Project/_git/Repo'
    })
  } finally {
    vi.unstubAllEnvs()
  }
})

it('resolves a fork push remote through its SSH alias', async () => {
  const origin = {
    host: 'dev.azure.com',
    organization: 'acme',
    project: 'platform',
    repository: 'web-app',
    apiBaseUrl: 'https://dev.azure.com/acme/platform',
    webBaseUrl: 'https://dev.azure.com/acme/platform/_git/web-app'
  }
  const ids = await readPushRepositoryIds(origin, {
    repoPath: '/repo',
    branchName: 'fix',
    localGitOptions: { wslDistro: 'Ubuntu' }
  })
  expect(ids).toEqual(['fork-id'])
})
