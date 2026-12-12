import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/components/worktree-jump/worktree-jump-palette-test-fixtures'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { getProjectCheckoutKey } from '../../../../../../shared/project/grouping/project-grouping-settings'
import type { ProjectHostSetup } from '../../../../../../shared/project/project-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { readFilterHiddenProjectRevealWorkspace } from './filter-hidden-project-reveal'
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
  overrides: Partial<Parameters<typeof readFilterHiddenProjectRevealWorkspace>[1]> = {}
): Worktree | null {
  return readFilterHiddenProjectRevealWorkspace(rowKey, {
    repoMap,
    projectGrouping,
    botListedWorktreeIdentities: new Set(),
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
    expect(
      resolve('repo:repo-beta', { projectGrouping: { ...projectGrouping, projectHostSetups: [] } })
    ).toBe(betaWorkspace)
    expect(
      resolve('project:beta::setup:repo-beta', {
        projectGrouping: { ...projectGrouping, groupingSettings: { mode: 'separate' } }
      })
    ).toBe(betaWorkspace)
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

  it('falls back to the hidden default checkout, not bot-listed or unregistered runtime rows', () => {
    const runtimeWorkspace = makeWorktree('repo-beta::/tmp/runtime', 'runtime', {
      repoId: 'repo-beta',
      hostId: toRuntimeExecutionHostId('unregistered')
    })
    const worktrees = [alphaWorkspace, featureBetaWorkspace, runtimeWorkspace, defaultBetaWorkspace]
    seedAlphaFilteredStore(worktrees)

    expect(
      resolve('project:beta', {
        worktrees,
        botListedWorktreeIdentities: new Set([getWorktreeHostIdentity(featureBetaWorkspace)])
      })
    ).toBe(defaultBetaWorkspace)
  })

  it('resolves a merged header independently of a visible separate checkout of its project', () => {
    const separateRepo = makeProjectRepo('repo-beta-separate')
    const separate = makeWorktree('repo-beta-separate::/tmp/extra', 'local', {
      repoId: separateRepo.id
    })
    const setup: ProjectHostSetup = {
      id: 'separate',
      projectId: 'beta',
      hostId: 'local',
      repoId: separateRepo.id,
      path: separateRepo.path,
      displayName: separateRepo.displayName,
      setupState: 'ready',
      setupMethod: 'cloned',
      createdAt: 0,
      updatedAt: 0
    }
    const mergedSetup = { ...setup, id: 'merged', repoId: 'repo-beta', path: '/repos/repo-beta' }
    const grouping = {
      ...projectGrouping,
      projectHostSetups: [setup, mergedSetup],
      groupingSettings: {
        mode: 'repository' as const,
        overrides: { [getProjectCheckoutKey(setup)]: 'separate' as const }
      }
    }
    expect(
      resolve('project:beta', {
        repoMap: new Map([...repoMap, [separateRepo.id, separateRepo]]),
        projectGrouping: grouping,
        worktrees: [separate, defaultBetaWorkspace],
        visibleWorktrees: [separate]
      })
    ).toBe(defaultBetaWorkspace)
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

    useAppStore.setState({ repos })
    expect(
      resolve('project:beta', {
        repoMap: getIndexedRepoMap(repos),
        worktrees: [alphaWorkspace, localBeta, remoteBeta]
      })
    ).toBe(remoteBeta)
  })
})
