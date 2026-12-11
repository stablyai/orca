import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/components/worktree-jump/worktree-jump-palette-test-fixtures'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import {
  indexHiddenProjects,
  NO_HIDDEN_PROJECTS
} from '../../../../../../shared/project/catalog/hidden-projects'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getFilterHiddenProjectRevealWorkspace } from './filter-hidden-project-reveal'
import {
  allWorkspaces,
  alphaWorkspace,
  betaWorkspace,
  makeProjectRepo,
  projectGrouping,
  projectRepos,
  repoMap
} from './filter-hidden-project-reveal-test-fixtures'

const initialState = useAppStore.getState()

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
    ...overrides
  })
}

/** Filters the sidebar to project alpha with default-branch workspaces hidden. */
function seedAlphaFilteredStore(
  worktrees: readonly Worktree[],
  worktreeLineageById: Record<string, WorktreeLineage> = {}
): void {
  const worktreesByRepo: Record<string, Worktree[]> = {}
  for (const worktree of worktrees) {
    ;(worktreesByRepo[worktree.repoId] ??= []).push(worktree)
  }
  useAppStore.setState({
    repos: projectRepos,
    worktreesByRepo,
    worktreeLineageById,
    filterRepoIds: ['repo-alpha'],
    hideDefaultBranchWorkspace: true
  })
}

const defaultBetaWorkspace = makeWorktree('repo-beta::/repos/repo-beta', 'main', {
  repoId: 'repo-beta',
  instanceId: 'inst-main',
  isMainWorktree: true
})
const featureBetaWorkspace = makeWorktree('repo-beta::/tmp/feature', 'feature', {
  repoId: 'repo-beta',
  instanceId: 'inst-feature',
  branch: 'refs/heads/feature'
})

describe('getFilterHiddenProjectRevealWorkspace', () => {
  afterEach(() => {
    useAppStore.setState(initialState, true)
  })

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
    const worktrees = [alphaWorkspace, defaultBetaWorkspace, featureBetaWorkspace]
    seedAlphaFilteredStore(worktrees)

    expect(resolve('project:beta', { worktrees })).toBe(featureBetaWorkspace)
  })

  it('does not pick a default-branch lineage parent shown only for its child', () => {
    const worktrees = [alphaWorkspace, defaultBetaWorkspace, featureBetaWorkspace]
    const lineage: WorktreeLineage = {
      worktreeId: featureBetaWorkspace.id,
      worktreeInstanceId: 'inst-feature',
      parentWorktreeId: defaultBetaWorkspace.id,
      parentWorktreeInstanceId: 'inst-main',
      origin: 'manual',
      capture: { source: 'manual-action', confidence: 'explicit' },
      createdAt: 1
    }
    seedAlphaFilteredStore(worktrees, { [featureBetaWorkspace.id]: lineage })

    expect(resolve('project:beta', { worktrees })).toBe(featureBetaWorkspace)
  })

  it('falls back to the first eligible workspace when none passes the other filters', () => {
    const featureWorkspace = makeWorktree('repo-beta::/tmp/feature', 'feature', {
      repoId: 'repo-beta'
    })

    expect(resolve('project:beta')).toBe(betaWorkspace)
    expect(
      resolve('project:beta', { worktrees: [alphaWorkspace, betaWorkspace, featureWorkspace] })
    ).toBe(betaWorkspace)
  })

  it('skips workspaces whose own host copy of the project is hidden', () => {
    const remoteHostId = toRuntimeExecutionHostId('box')
    const repos = [
      makeProjectRepo('repo-beta', { hiddenAt: 1 }),
      makeProjectRepo('repo-beta', { executionHostId: remoteHostId })
    ]
    const localBeta = makeWorktree('repo-beta::/tmp/local', 'local', { repoId: 'repo-beta' })
    const remoteBeta = makeWorktree('repo-beta::/tmp/remote', 'remote', {
      repoId: 'repo-beta',
      hostId: remoteHostId
    })

    expect(
      resolve('project:beta', {
        hiddenProjects: indexHiddenProjects(repos, 'local'),
        worktrees: [alphaWorkspace, localBeta, remoteBeta]
      })
    ).toBe(remoteBeta)
  })
})
