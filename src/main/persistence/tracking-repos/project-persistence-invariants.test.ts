import { describe, expect, it } from 'vitest'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { mergeProjectHostSetupCompatibilityState } from './project-host-compatibility'
import { mergeProjectCompatibilityProject } from '../../../shared/project/catalog/project-compatibility-merge'
import { ProjectHostPersistenceOperations } from './project-host-operations'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'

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
  it('preserves standalone repoless projects across repo projection sync', () => {
    const standalone: Project = {
      id: 'proj_repoless',
      displayName: 'Research Hub',
      badgeColor: '#1e56a0',
      shortCode: 'RSH',
      isStandalone: true,
      members: [],
      config: { instructionsPath: 'AGENTS.md' },
      configUpdatedAt: 2000,
      sourceRepoIds: [],
      createdAt: 1500,
      updatedAt: 2000
    }

    const merged = mergeProjectHostSetupCompatibilityState(
      { projects: [standalone], projectHostSetups: [] },
      [makeRepo()]
    )

    expect(merged.projects.find((p) => p.id === 'proj_repoless')).toEqual(standalone)
    expect(merged.projects.some((p) => p.id === 'repo:repo-1')).toBe(true)
  })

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

  it('allows multiple member setups on the same (projectId, hostId) without dropping member 2', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProjectHostPersistenceOperations only accesses repos, projects, and projectHostSetups in this test
    const state = {
      repos: [makeRepo({ id: 'repo-1' })],
      projects: [],
      projectHostSetups: []
    } as unknown as PersistedState

    const ops = new ProjectHostPersistenceOperations({
      state,
      gitUsernameCache: new Map(),
      bumpLocalWorktreeScanGeneration: () => {},
      hydrateRepo: (r) => r,
      updateRepoBackedProjectHostSetup: () => null,
      updateIndependentProjectHostSetup: (s) => s,
      removeProjectForHost: () => {},
      scheduleSave: () => {}
    })

    const project = ops.createProject({
      id: 'proj_multi',
      displayName: 'Fullstack',
      members: [
        { id: 'mem-api', displayName: 'api', kind: 'git' },
        { id: 'mem-web', displayName: 'web', kind: 'git' }
      ]
    })

    const setup1 = ops.createProjectHostSetup({
      projectId: project.id,
      memberId: 'mem-api',
      hostId: 'local',
      path: '/tmp/api'
    })
    const setup2 = ops.createProjectHostSetup({
      projectId: project.id,
      memberId: 'mem-web',
      hostId: 'local',
      path: '/tmp/web'
    })

    expect(setup1?.setup.memberId).toBe('mem-api')
    expect(setup2?.setup.memberId).toBe('mem-web')
    expect(state.projectHostSetups).toHaveLength(2)

    const synced = mergeProjectHostSetupCompatibilityState(state, state.repos)
    const multiSetups = synced.projectHostSetups.filter((s) => s.projectId === 'proj_multi')
    expect(multiSetups.map((s) => s.memberId)).toEqual(['mem-api', 'mem-web'])
  })

  it('prevents a stale host overlay from clobbering newer portable config in cross-host merge', () => {
    const newer: Project = {
      id: 'github:acme/app',
      displayName: 'app',
      badgeColor: '#146c54',
      shortCode: 'APP',
      config: { agentCwd: 'repo-a', agentDefaults: { model: 'claude-fable-5-2' } },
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
      config: { agentCwd: 'repo-old', agentDefaults: { model: 'old-model' } },
      configUpdatedAt: 3000,
      sourceRepoIds: ['r2'],
      createdAt: 1000,
      updatedAt: 9500
    }

    const merged = mergeProjectCompatibilityProject(newer, staleOverlay)
    expect(merged.shortCode).toBe('APP')
    expect(merged.config).toEqual({
      agentCwd: 'repo-a',
      agentDefaults: { model: 'claude-fable-5-2' }
    })
    expect(merged.configUpdatedAt).toBe(9000)
    expect(merged.sourceRepoIds).toEqual(['r1', 'r2'])
  })
})
