import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { translate } from '../../../i18n/mobile-i18n'
import {
  buildNewWorkspaceProjectOptions,
  buildNewWorkspaceProjectSections,
  buildNewWorkspaceRunTargetOptions,
  getRecentNewWorkspaceProjectIds,
  getSelectedNewWorkspaceProjectOption,
  orderNewWorkspaceProjectsByIds
} from './new-workspace-project-targets'

function clone(id: string, project: string, path: string, executionHostId?: ExecutionHostId) {
  return { id, displayName: id, path, executionHostId, upstream: { owner: 'acme', repo: project } }
}

it('offers and keeps the picked clone, whichever other clones its repository has', () => {
  const repos = [
    clone('web', 'web', '/code/web'),
    clone('web-release', 'web', '/code/web-release'),
    clone('web-server', 'web', '/srv/web', 'runtime:box'),
    clone('docs', 'docs', '/code/docs'),
    clone('docs-server', 'docs', '/srv/docs', 'runtime:box')
  ]
  const options = buildNewWorkspaceProjectOptions(repos)

  expect(options.map(({ label, detail }) => [label, detail])).toEqual([
    ['web', '/code/web'],
    ['web-release', '/code/web-release'],
    ['web-server', 'acme/web'],
    ['docs', 'acme/docs']
  ])
  const picked = repos.map((repo) => [
    getSelectedNewWorkspaceProjectOption(options, repo)?.label,
    buildNewWorkspaceRunTargetOptions(repos, repo, translate).map((target) => target.repo.id)
  ])
  expect(picked).toEqual([
    ['web', ['web', 'web-server']],
    ['web-release', ['web-release', 'web-server']],
    ['web-server', ['web', 'web-server']],
    ['docs', ['docs', 'docs-server']],
    ['docs', ['docs', 'docs-server']]
  ])
})

function makeRepo(
  id: string,
  displayName: string,
  options?: {
    executionHostId?: ExecutionHostId
    upstream?: { provider: 'github'; owner: string; repo: string }
  }
) {
  return {
    id,
    displayName,
    path: `/repos/${displayName}`,
    ...options
  }
}

describe('getRecentNewWorkspaceProjectIds', () => {
  it('ranks projects by newest non-archived activity scoped to each repo host', () => {
    const sharedDesktop = makeRepo('r-shared', 'desktop-shared', {
      upstream: { provider: 'github', owner: 'acme', repo: 'desktop-shared' }
    })
    const sharedServer = makeRepo('r-shared', 'server-shared', {
      executionHostId: 'runtime:srv-1',
      upstream: { provider: 'github', owner: 'acme', repo: 'server-shared' }
    })
    const repos = [
      makeRepo('r-alpha', 'alpha'),
      makeRepo('r-beta', 'beta'),
      makeRepo('r-desktop', 'desktop-only'),
      sharedDesktop,
      sharedServer
    ]
    const options = buildNewWorkspaceProjectOptions(repos)

    const recentIds = getRecentNewWorkspaceProjectIds(options, repos, [
      { repoId: 'r-alpha', lastActivityAt: 100 },
      { repoId: 'r-beta', lastActivityAt: 500, isArchived: true },
      { repoId: 'r-shared', hostId: 'runtime:srv-1', lastActivityAt: 300 },
      { repoId: 'r-desktop', lastActivityAt: 200 }
    ])

    expect(recentIds).toEqual([
      options.find((o) => o.label === 'server-shared')!.id,
      options.find((o) => o.label === 'desktop-only')!.id,
      options.find((o) => o.label === 'alpha')!.id
    ])
  })
})

describe('buildNewWorkspaceProjectSections', () => {
  const labels = { recent: 'Recent', projects: 'Projects', folders: 'Folders' }

  it('stays flat below 6 items and splits into Recent (capped at 3), Projects, and Folders at 6+', () => {
    const five = Array.from({ length: 5 }, (_, i) => ({ id: `p${i}`, label: `proj-${i}` }))
    expect(
      buildNewWorkspaceProjectSections({
        projectItems: five,
        groupItems: [],
        recentProjectIds: ['p4', 'p2'],
        labels
      })
    ).toBeUndefined()

    const seven = Array.from({ length: 7 }, (_, i) => ({ id: `p${i}`, label: `proj-${i}` }))
    const groups = [{ id: 'group:g1', label: 'Workspace Group' }]
    const ordered = orderNewWorkspaceProjectsByIds(seven, ['p6', 'p5', 'p4', 'p3', 'p2'])
    const sections = buildNewWorkspaceProjectSections({
      projectItems: ordered,
      groupItems: groups,
      recentProjectIds: ['p6', 'p5', 'p4', 'p3', 'p2'],
      labels
    })

    expect(sections?.map((s) => [s.id, s.items.map((i) => i.id)])).toEqual([
      ['recent', ['p6', 'p5', 'p4']],
      ['projects', ['p3', 'p2', 'p0', 'p1']],
      ['folders', ['group:g1']]
    ])
  })
})
