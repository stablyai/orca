import { expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { listAccessibleProjects } from './project-view-discovery'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
}))

const orgNode = (login: string, id: string, number: number, title: string) => ({
  login,
  projectsV2: {
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: [{ id, number, title, url: `https://github.com/orgs/${login}/projects/${number}` }]
  }
})

it('recovers authorized org projects on SAML SSO null-bubbling and breaks on a later full org error', async () => {
  const viewer = JSON.stringify({
    data: {
      viewer: {
        login: 'octocat',
        url: 'https://github.com/octocat',
        projectsV2: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            {
              id: 'PVT_viewer',
              number: 1,
              title: 'Personal',
              url: 'https://github.com/users/octocat/projects/1',
              owner: { __typename: 'User', login: 'octocat' }
            }
          ]
        }
      }
    }
  })
  const samlMessage = 'Resource protected by organization SAML enforcement.'
  const partialPage1 = JSON.stringify({
    data: {
      viewer: {
        organizations: {
          pageInfo: { hasNextPage: true, endCursor: 'cursor-1' },
          nodes: [orgNode('allowed-org', 'PVT_org', 4, 'Roadmap'), null]
        }
      }
    },
    errors: [
      {
        type: 'FORBIDDEN',
        path: ['viewer', 'organizations', 'nodes', 1, 'projectsV2'],
        message: samlMessage
      }
    ]
  })
  const page2 = JSON.stringify({
    data: {
      viewer: {
        organizations: {
          pageInfo: { hasNextPage: true, endCursor: 'cursor-2' },
          nodes: [orgNode('second-org', 'PVT_org_2', 5, 'Infra')]
        }
      }
    }
  })
  const page3FullError = JSON.stringify({
    data: { viewer: { organizations: null } },
    errors: [
      { type: 'INSUFFICIENT_SCOPES', path: ['viewer', 'organizations'], message: 'Missing scope.' }
    ]
  })
  const page4Sentinel = JSON.stringify({
    data: {
      viewer: {
        organizations: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [orgNode('after-break-org', 'PVT_after_break', 9, 'After break')]
        }
      }
    }
  })

  vi.mocked(ghExecFileAsync)
    .mockResolvedValueOnce({ stdout: viewer, stderr: '' })
    .mockRejectedValueOnce(
      Object.assign(new Error(samlMessage), { stdout: partialPage1, stderr: `gh: ${samlMessage}` })
    )
    .mockResolvedValueOnce({ stdout: page2, stderr: '' })
    .mockRejectedValueOnce(
      Object.assign(new Error('Missing scope.'), { stdout: page3FullError, stderr: '' })
    )
    .mockResolvedValueOnce({ stdout: page4Sentinel, stderr: '' })

  expect(await listAccessibleProjects({ host: 'github.com' })).toEqual({
    ok: true,
    projects: [
      {
        id: 'PVT_viewer',
        host: 'github.com',
        owner: 'octocat',
        ownerType: 'user',
        number: 1,
        title: 'Personal',
        url: 'https://github.com/users/octocat/projects/1',
        source: 'viewer'
      },
      {
        id: 'PVT_org',
        host: 'github.com',
        owner: 'allowed-org',
        ownerType: 'organization',
        number: 4,
        title: 'Roadmap',
        url: 'https://github.com/orgs/allowed-org/projects/4',
        source: 'org:allowed-org'
      },
      {
        id: 'PVT_org_2',
        host: 'github.com',
        owner: 'second-org',
        ownerType: 'organization',
        number: 5,
        title: 'Infra',
        url: 'https://github.com/orgs/second-org/projects/5',
        source: 'org:second-org'
      }
    ],
    partialFailures: [{ owner: '*', message: samlMessage }]
  })
})
