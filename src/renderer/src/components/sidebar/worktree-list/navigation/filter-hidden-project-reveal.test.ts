import { describe, expect, it } from 'vitest'
import { makeWorktree } from '@/components/worktree-jump/worktree-jump-palette-test-fixtures'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Project } from '../../../../../../shared/project/project-types'
import type { ProjectGroupingModel } from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  indexHiddenProjects,
  NO_HIDDEN_PROJECTS
} from '../../../../../../shared/project/catalog/hidden-projects'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getFilterHiddenProjectRevealWorkspace } from './filter-hidden-project-reveal'

function makeRepo(id: string, overrides: Partial<Repo> = {}): Repo {
  return {
    id,
    path: `/repos/${id}`,
    displayName: id,
    badgeColor: '#000000',
    addedAt: 0,
    ...overrides
  }
}

function makeProject(id: string, sourceRepoIds: string[]): Project {
  return { id, displayName: id, badgeColor: '#000000', sourceRepoIds, createdAt: 0, updatedAt: 0 }
}

const repoMap = new Map([makeRepo('repo-alpha'), makeRepo('repo-beta')].map((r) => [r.id, r]))
const projectGrouping: ProjectGroupingModel = {
  projects: [makeProject('alpha', ['repo-alpha']), makeProject('beta', ['repo-beta'])],
  projectHostSetups: []
}
const alphaWorkspace = makeWorktree('repo-alpha::/tmp/alpha', 'alpha', { repoId: 'repo-alpha' })
const betaWorkspace = makeWorktree('repo-beta::/tmp/beta', 'beta', { repoId: 'repo-beta' })
const allWorkspaces = [alphaWorkspace, betaWorkspace]

function resolve(
  rowKey: string,
  overrides: Partial<Parameters<typeof getFilterHiddenProjectRevealWorkspace>[0]> = {}
): Worktree | null {
  return getFilterHiddenProjectRevealWorkspace({
    rowKey,
    repoMap,
    projectGrouping,
    hiddenProjects: NO_HIDDEN_PROJECTS,
    visibleWorktrees: [alphaWorkspace],
    worktrees: allWorkspaces,
    readScopeWidenedVisibleWorktrees: () => [],
    ...overrides
  })
}

describe('getFilterHiddenProjectRevealWorkspace', () => {
  it('maps project and repo header keys to a filter-hidden workspace', () => {
    expect(resolve('project:beta')).toBe(betaWorkspace)
    expect(resolve('repo:repo-beta')).toBe(betaWorkspace)
    expect(resolve('project:beta::setup:repo-beta')).toBe(betaWorkspace)
  })

  it('leaves projects with a visible workspace to the collapsed-ancestor reveal', () => {
    expect(resolve('project:alpha')).toBeNull()
    expect(resolve('project:beta', { visibleWorktrees: allWorkspaces })).toBeNull()
  })

  it('finds nothing for unknown projects or projects with only archived workspaces', () => {
    expect(resolve('project:missing')).toBeNull()
    expect(
      resolve('project:beta', {
        visibleWorktrees: [],
        worktrees: [{ ...betaWorkspace, isArchived: true }]
      })
    ).toBeNull()
  })

  it('prefers the workspace only the project filter hides over the default workspace listed first', () => {
    const defaultWorkspace = makeWorktree('repo-beta::/repos/repo-beta', 'main', {
      repoId: 'repo-beta',
      isMainWorktree: true
    })
    const featureWorkspace = makeWorktree('repo-beta::/tmp/feature', 'feature', {
      repoId: 'repo-beta',
      branch: 'refs/heads/feature'
    })

    expect(
      resolve('project:beta', {
        worktrees: [alphaWorkspace, defaultWorkspace, featureWorkspace],
        readScopeWidenedVisibleWorktrees: () => [alphaWorkspace, featureWorkspace]
      })
    ).toBe(featureWorkspace)
  })

  it('falls back to the lone workspace only when no workspace passes the other filters', () => {
    const featureWorkspace = makeWorktree('repo-beta::/tmp/feature', 'feature', {
      repoId: 'repo-beta'
    })

    expect(resolve('project:beta')).toBe(betaWorkspace)
    expect(
      resolve('project:beta', { worktrees: [alphaWorkspace, betaWorkspace, featureWorkspace] })
    ).toBeNull()
  })

  it('skips workspaces whose own host copy of the project is hidden', () => {
    const remoteHostId = toRuntimeExecutionHostId('box')
    const repos = [
      makeRepo('repo-beta', { hiddenAt: 1 }),
      makeRepo('repo-beta', { executionHostId: remoteHostId })
    ]
    const localBeta = makeWorktree('repo-beta::/tmp/local', 'local', { repoId: 'repo-beta' })
    const remoteBeta = makeWorktree('repo-beta::/tmp/remote', 'remote', {
      repoId: 'repo-beta',
      hostId: remoteHostId
    })

    expect(
      resolve('project:beta', {
        hiddenProjects: indexHiddenProjects(repos, 'local'),
        worktrees: [alphaWorkspace, localBeta, remoteBeta],
        readScopeWidenedVisibleWorktrees: () => [localBeta, remoteBeta]
      })
    ).toBe(remoteBeta)
  })
})
