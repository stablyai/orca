import { afterEach, describe, expect, it } from 'vitest'
import type { Project } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import { createHostedSandboxControlPlaneClient } from './hosted-sandbox-control-plane-client'
import { createHostedSandboxDriver } from './hosted-sandbox-driver'
import { createFakeHostedControlPlane } from './fake-hosted-control-plane.test-support'
import { setCloudProjectLinkSource } from './cloud-projects/cloud-project-create-link'
import { setCloudProjectStartSupport } from './cloud-projects/cloud-project-multi-repo-start'
import { createHostedSandboxStepProvider } from './hosted-sandbox-recipe'

const repo = (id: string, fullName: string): Repo => ({
  id,
  path: `/work/${fullName}`,
  displayName: fullName,
  badgeColor: '#000',
  addedAt: 1,
  gitRemoteIdentity: {
    canonicalKey: `github.com/${fullName}`,
    remoteName: 'origin',
    remoteUrl: `https://github.com/${fullName}`
  }
})
const repos = [repo('r-api', 'acme/api'), repo('r-web', 'acme/web')]
const project: Project = {
  id: 'p1',
  displayName: 'Shop',
  badgeColor: '#000',
  sourceRepoIds: ['folder'],
  members: [
    { id: 'a', displayName: 'api', kind: 'git', repoId: 'r-api', defaultBaseBranch: 'main' },
    { id: 'w', displayName: 'web', kind: 'git', repoId: 'r-web' }
  ],
  cloudTarget: { kind: 'orca-cloud', projectId: 'env_00000001' },
  createdAt: 1,
  updatedAt: 1
}

afterEach(() => {
  setCloudProjectLinkSource(null)
  setCloudProjectStartSupport(null)
})

describe('Orca Cloud create from a multi-repo project', () => {
  it('names the Cloud project and every repository’s folder, and no single repo', async () => {
    const store = { getProjects: () => [project], getRepos: () => repos }
    setCloudProjectLinkSource(store)
    setCloudProjectStartSupport({
      ...store,
      multiRepoAvailable: async () => true,
      link: async () => undefined
    })
    const plane = createFakeHostedControlPlane()
    const bodies: unknown[] = []
    const driver = createHostedSandboxDriver(
      createHostedSandboxControlPlaneClient({
        baseUrl: 'https://sandbox.cloud.test',
        getAccessToken: async () => plane.token,
        fetch: async (input, init) => {
          if (init?.method === 'POST' && String(input).endsWith('/v1/sandboxes')) {
            bodies.push(JSON.parse(String(init.body)))
          }
          return plane.fetch(input, init)
        }
      })
    )
    const step = createHostedSandboxStepProvider(driver)
    const created = await step({
      mode: 'create',
      repoPath: '/work/shop',
      context: { recipeId: 'orca-cloud', repoPath: '/work/shop', projectId: 'p1', instanceId: 'i1' }
    })
    // The fake control plane parses it with the desktop's create schema: `repos` is accepted there.
    expect(created.exitCode).toBe(0)
    expect(bodies).toEqual([
      expect.objectContaining({
        cloudProjectId: 'env_00000001',
        repos: [
          { url: 'https://github.com/acme/api', dir: 'api', ref: 'main' },
          { url: 'https://github.com/acme/web', dir: 'web' }
        ]
      })
    ])
    expect(bodies[0]).not.toHaveProperty('repo')
  })
})
