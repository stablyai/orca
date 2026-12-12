import { describe, expect, it } from 'vitest'
import { filterGitHubProjectPickerProjects } from './github-project-picker-filter'
import type { GitHubProjectSummary } from '../../../../../shared/github/projects/project-types'

function project(overrides: Partial<GitHubProjectSummary>): GitHubProjectSummary {
  return {
    id: 'p1',
    owner: 'octocat',
    ownerType: 'user',
    number: 1,
    title: 'Roadmap',
    url: 'https://github.com/users/octocat/projects/1',
    source: 'viewer',
    ...overrides
  }
}

const noPicks = { pinned: [], recent: [] } as const

describe('filterGitHubProjectPickerProjects', () => {
  it.each([
    { stored: 'decomposed', title: 'Café Dashboard'.normalize('NFD'), query: 'Café' },
    { stored: 'composed', title: 'Café Dashboard', query: 'Café'.normalize('NFD') }
  ])('finds a title stored $stored whatever accent form is typed', ({ title, query }) => {
    const projects = [project({ id: 'a', title })]
    expect(
      filterGitHubProjectPickerProjects({ projects, ...noPicks, query }).map((p) => p.id)
    ).toEqual(['a'])
  })

  it('keeps plain substring and number matching and drops non-matches', () => {
    const projects = [
      project({ id: 'a', owner: 'octocat', title: 'Roadmap', number: 7 }),
      project({ id: 'b', owner: 'hubot', title: 'Backlog', number: 12 })
    ]
    expect(
      filterGitHubProjectPickerProjects({ projects, ...noPicks, query: 'ROAD' }).map((p) => p.id)
    ).toEqual(['a'])
    expect(
      filterGitHubProjectPickerProjects({ projects, ...noPicks, query: '12' }).map((p) => p.id)
    ).toEqual(['b'])
    expect(filterGitHubProjectPickerProjects({ projects, ...noPicks, query: 'nobody' })).toEqual([])
  })
})
