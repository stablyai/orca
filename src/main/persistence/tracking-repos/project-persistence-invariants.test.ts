import { describe, expect, it } from 'vitest'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { mergeProjectHostSetupCompatibilityState } from './project-host-compatibility'
import { mergeProjectCompatibilityProject } from '../../../shared/project/catalog/project-compatibility-merge'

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

describe('Project persistence invariants', () => {
  it('carries user-authored members, config, and shortCode through repo->github identity succession', () => {
    const prior: Project = {
      id: 'repo:repo-1',
      displayName: 'acme',
      badgeColor: '#146c54',
      shortCode: 'ACME',
      members: [{ id: 'm1', displayName: 'api', kind: 'git', repoId: 'repo-1' }],
      config: { secretDeclarations: [{ name: 'DATABASE_URL', required: true }] },
      configUpdatedAt: 5000,
      sourceRepoIds: ['repo-1'],
      createdAt: 1000,
      updatedAt: 5000
    }

    const promotedRepo = makeRepo({
      id: 'repo-1',
      upstream: { owner: 'acme', repo: 'api' }
    })

    const merged = mergeProjectHostSetupCompatibilityState(
      { projects: [prior], projectHostSetups: [] },
      [promotedRepo]
    )

    const promoted = merged.projects.find((p) => p.id === 'github:acme/api')
    expect(promoted).toBeDefined()
    expect(promoted?.shortCode).toBe('ACME')
    expect(promoted?.members).toEqual(prior.members)
    expect(promoted?.config).toEqual(prior.config)
    expect(promoted?.configUpdatedAt).toBe(5000)
  })

  it('prevents a stale host overlay from clobbering newer portable config in cross-host merge', () => {
    const newer: Project = {
      id: 'github:acme/app',
      displayName: 'app',
      badgeColor: '#146c54',
      shortCode: 'APP',
      config: { agentDefaults: { model: 'claude-fable-5-2' } },
      configUpdatedAt: 9000,
      sourceRepoIds: ['r1'],
      createdAt: 1000,
      updatedAt: 9000
    }
    const staleOverlay: Project = {
      id: 'github:acme/app',
      displayName: 'app',
      badgeColor: '#146c54',
      shortCode: 'OLD',
      config: { agentDefaults: { model: 'old-model' } },
      configUpdatedAt: 3000,
      sourceRepoIds: ['r2'],
      createdAt: 1000,
      updatedAt: 9500
    }

    const merged = mergeProjectCompatibilityProject(newer, staleOverlay)
    expect(merged.shortCode).toBe('APP')
    expect(merged.config).toEqual({ agentDefaults: { model: 'claude-fable-5-2' } })
    expect(merged.configUpdatedAt).toBe(9000)
    expect(merged.sourceRepoIds).toEqual(['r1', 'r2'])
  })
})
