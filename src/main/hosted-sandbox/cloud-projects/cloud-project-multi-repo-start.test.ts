import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  isOrcaCloudMultiRepoStart,
  orcaCloudCreateCheckouts,
  prepareOrcaCloudMultiRepoStart,
  setCloudProjectStartSupport
} from './cloud-project-multi-repo-start'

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

function multiRepo(cloudTarget?: Project['cloudTarget']): Project {
  return {
    id: 'p1',
    displayName: 'Shop',
    badgeColor: '#000',
    sourceRepoIds: ['folder'],
    members: [
      { id: 'a', displayName: 'api', kind: 'git', repoId: 'r-api' },
      { id: 'w', displayName: 'web', kind: 'git', repoId: 'r-web' }
    ],
    ...(cloudTarget ? { cloudTarget } : {}),
    createdAt: 1,
    updatedAt: 1
  }
}

function install(
  project: Project,
  multiRepoAvailable: boolean,
  link = vi.fn(async (_projectId: string) => undefined)
) {
  const projects = [project]
  setCloudProjectStartSupport({
    getProjects: () => projects,
    getRepos: () => [repo('r-api', 'acme/api'), repo('r-web', 'acme/web')],
    multiRepoAvailable: async () => multiRepoAvailable,
    link: async (projectId) => {
      await link(projectId)
      projects[0] = multiRepo({
        kind: 'orca-cloud',
        projectId: 'env_00000001',
        machineSize: 'standard',
        secretProviderMode: 'cloud-vault'
      })
    }
  })
  return link
}

afterEach(() => setCloudProjectStartSupport(null))

describe('starting a multi-repo project on Orca Cloud', () => {
  it('stops with the reason while the control plane runs one repository per project', async () => {
    install(multiRepo(), false)
    expect(isOrcaCloudMultiRepoStart('p1')).toBe(true)
    expect(await prepareOrcaCloudMultiRepoStart('p1')).toMatchObject({
      errorCode: 'cloudMultiRepoUnavailable'
    })
  })

  it('links the project first, then names every repository’s folder', async () => {
    const link = install(multiRepo(), true)
    expect(await prepareOrcaCloudMultiRepoStart('p1')).toBeNull()
    expect(link).toHaveBeenCalledWith('p1')
    expect(orcaCloudCreateCheckouts('p1')?.map((checkout) => checkout.dir)).toEqual(['api', 'web'])
  })

  it('says why when linking fails (e.g. only owners and admins can create the Cloud project)', async () => {
    install(
      multiRepo(),
      true,
      vi.fn(async (_projectId: string): Promise<undefined> => {
        throw new Error('Only owners and admins can do this.')
      })
    )
    expect(await prepareOrcaCloudMultiRepoStart('p1')).toEqual({
      error: 'Only owners and admins can do this.'
    })
  })

  it('leaves single-repo and unknown projects to the usual path', () => {
    install(multiRepo(), true)
    expect(isOrcaCloudMultiRepoStart('other')).toBe(false)
    expect(isOrcaCloudMultiRepoStart(undefined)).toBe(false)
  })
})
