import { describe, expect, it } from 'vitest'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { applyProjectRecordUpdates } from './project-record-mutations'
import { mergeProjectHostSetupCompatibilityState } from './project-host-compatibility'

function makeRepo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'repo-1',
    path: '/tmp/repo-1',
    displayName: 'repo-1',
    badgeColor: '#146c54',
    addedAt: 1000,
    ...overrides
  }
}

describe('project tags persistence', () => {
  it('keeps tags across a display-name rename and repo-to-github identity succession', () => {
    const project: Project = {
      id: 'repo:repo-1',
      displayName: 'acme',
      badgeColor: '#146c54',
      sourceRepoIds: ['repo-1'],
      createdAt: 1000,
      updatedAt: 1000
    }

    applyProjectRecordUpdates(project, { tags: [' Research ', 'student supervision'] }, () => {})
    expect(project.tags).toEqual(['research', 'student-supervision'])

    applyProjectRecordUpdates(project, { displayName: 'Thesis 2026' }, () => {})
    expect(project.displayName).toBe('Thesis 2026')
    expect(project.tags).toEqual(['research', 'student-supervision'])

    const merged = mergeProjectHostSetupCompatibilityState(
      { projects: [project], projectHostSetups: [] },
      [makeRepo({ id: 'repo-1', upstream: { owner: 'acme', repo: 'thesis' } })]
    )
    const promoted = merged.projects.find((entry) => entry.id === 'github:acme/thesis')
    expect(promoted?.tags).toEqual(['research', 'student-supervision'])
  })
})
