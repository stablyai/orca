import { describe, expect, it, vi } from 'vitest'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { CloudProjectClient } from './cloud-project-client'
import { createCloudProjectService } from './cloud-project-service'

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

const project: Project = {
  id: 'p1',
  displayName: 'Shop',
  badgeColor: '#000',
  sourceRepoIds: ['folder'],
  members: [
    { id: 'm1', displayName: 'api', kind: 'git', repoId: 'r-api' },
    { id: 'm2', displayName: 'web', kind: 'git', repoId: 'r-web' }
  ],
  createdAt: 1,
  updatedAt: 1
}

function setup(features: string[] | undefined) {
  const projects = [project]
  const create = vi.fn(async (input: Parameters<CloudProjectClient['create']>[0]) => ({
    id: 'env_00000001',
    name: input.name,
    repos: input.repos.map((entry) => ({ ...entry, fullName: null })),
    machineSize: 'standard' as const,
    envVars: {},
    secrets: [],
    revision: 1,
    updatedAt: 1
  }))
  const unused = async (): Promise<never> => {
    throw new Error('not used here')
  }
  const client: CloudProjectClient = {
    list: async () => ({ projects: [], canAdmin: true, ...(features ? { features } : {}) }),
    create,
    get: unused,
    update: unused,
    variables: unused,
    putVariable: unused,
    deleteVariable: unused
  }
  const service = createCloudProjectService({
    client: () => client,
    isConfigured: () => true,
    store: {
      getProjects: () => projects,
      getRepos: () => [repo('r-api', 'acme/api'), repo('r-web', 'acme/web')],
      updateProject: (_id, updates) => {
        Object.assign(projects[0]!, updates)
        return projects[0]!
      }
    },
    onProjectChanged: () => undefined
  })
  return { service, create }
}

describe('Cloud project service, multi-repo projects', () => {
  it('refuses a multi-repo project while Cloud runs one repository per project', async () => {
    const { service } = setup(undefined)
    expect(await service.multiRepoAvailable()).toBe(false)
    expect(await service.status('p1')).toEqual({ state: 'refused', refusal: 'multi_repo' })
  })

  it('offers it, and creates the Cloud project with every repository, once Cloud lists the feature', async () => {
    const { service, create } = setup(['multi-repo'])
    expect(await service.multiRepoAvailable()).toBe(true)
    expect(await service.status('p1')).toEqual({ state: 'unlinked', match: null, canAdmin: true })
    await service.link('p1').catch(() => undefined)
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        repos: [
          { url: 'https://github.com/acme/api', defaultBranch: null },
          { url: 'https://github.com/acme/web', defaultBranch: null }
        ]
      })
    )
  })
})
