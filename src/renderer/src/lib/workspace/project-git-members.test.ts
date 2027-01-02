import { expect, it } from 'vitest'
import type { Project } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { findProjectForRepo, getMainWorkspaceGitMembers } from './project-git-members'

const repo = (id: string, path: string): Repo => ({ id, displayName: id, path }) as unknown as Repo

const project = (members: Project['members'], id = 'project-1'): Project =>
  ({
    id,
    displayName: 'p',
    badgeColor: '',
    sourceRepoIds: [],
    members,
    createdAt: 0,
    updatedAt: 0
  }) as Project

const anchor = repo('api', 'D:\\code\\api')

it('lists path-only Git members on the anchor host beside the anchor checkout', () => {
  const members = getMainWorkspaceGitMembers({
    project: project([
      { id: 'm-api', displayName: 'api', kind: 'git', repoId: 'api', sourcePath: 'D:\\code\\api' },
      { id: 'm-web', displayName: 'web', kind: 'git', sourcePath: 'D:\\code\\web' },
      { id: 'm-mobile', displayName: 'mobile', kind: 'git', sourcePath: 'D:\\code\\mobile' },
      { id: 'm-docs', displayName: 'docs', kind: 'folder', sourcePath: 'D:\\code\\docs' }
    ]),
    repositories: [anchor],
    anchorRepo: anchor,
    anchorPath: 'D:\\code\\api',
    anchorHostId: 'local'
  })
  expect(
    members?.map((member) => [member.displayName, member.checkoutPath, member.repoId])
  ).toEqual([
    ['api', 'D:\\code\\api', 'api'],
    ['web', 'D:\\code\\web', undefined],
    ['mobile', 'D:\\code\\mobile', undefined]
  ])
})

it('resolves linked repositories by id when the member carries no sourcePath', () => {
  const web = repo('web', 'D:\\code\\web')
  const members = getMainWorkspaceGitMembers({
    project: project([{ id: 'm-web', displayName: 'web', kind: 'git', repoId: 'web' }]),
    repositories: [anchor, web],
    anchorRepo: anchor,
    anchorPath: 'D:\\code\\api',
    anchorHostId: 'local'
  })
  expect(members?.find((member) => member.displayName === 'web')).toMatchObject({
    checkoutPath: 'D:\\code\\web',
    repoId: 'web'
  })
})

it('skips checkouts owned by another host and keeps a lone anchor out of the picker', () => {
  expect(
    getMainWorkspaceGitMembers({
      project: project([
        {
          id: 'm-web',
          displayName: 'web',
          kind: 'git',
          sourcePath: 'D:\\code\\web',
          sourceHostId: 'ssh:box'
        }
      ]),
      repositories: [anchor],
      anchorRepo: anchor,
      anchorPath: 'D:\\code\\api',
      anchorHostId: 'local'
    })
  ).toBeNull()
  expect(
    getMainWorkspaceGitMembers({
      project: project([]),
      repositories: [anchor],
      anchorRepo: anchor,
      anchorPath: 'D:\\code\\api',
      anchorHostId: 'local'
    })
  ).toBeNull()
})

it('prefers the durable project id when resolving a workspace project', () => {
  const byRepoId = project([], 'api')
  const byMember = project(
    [{ id: 'm-api', displayName: 'api', kind: 'git', repoId: 'api' }],
    'standalone'
  )
  const standalone = project([], 'durable-project')
  expect(findProjectForRepo([byRepoId, byMember, standalone], 'api', 'durable-project')).toBe(
    standalone
  )
  expect(findProjectForRepo([byRepoId, byMember], 'api')).toBe(byRepoId)
  expect(findProjectForRepo([byMember], 'api')).toBe(byMember)
  expect(findProjectForRepo([], 'api')).toBeNull()
})
