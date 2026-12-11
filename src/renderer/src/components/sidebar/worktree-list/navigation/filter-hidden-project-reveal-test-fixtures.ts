import { makeWorktree } from '@/components/worktree-jump/worktree-jump-palette-test-fixtures'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Project, ProjectHostSetup } from '../../../../../../shared/project/project-types'
import type { ProjectGroupingModel } from '../../../../../../shared/sidebar-list/sections/project-section-grouping'

export function makeProjectRepo(id: string, overrides: Partial<Repo> = {}): Repo {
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

export function makeProjectSetup(projectId: string, repo: Repo): ProjectHostSetup {
  return {
    id: repo.id,
    projectId,
    repoId: repo.id,
    hostId: repo.executionHostId ?? 'local',
    path: repo.path,
    displayName: repo.displayName,
    setupMethod: 'cloned',
    setupState: 'ready',
    createdAt: 0,
    updatedAt: 0
  }
}

export const projectRepos = [makeProjectRepo('repo-alpha'), makeProjectRepo('repo-beta')]
export const repoMap = new Map(projectRepos.map((repo) => [repo.id, repo]))
export const projectGrouping: ProjectGroupingModel = {
  projects: [makeProject('alpha', ['repo-alpha']), makeProject('beta', ['repo-beta'])],
  projectHostSetups: projectRepos.map((repo) =>
    makeProjectSetup(repo.id.slice('repo-'.length), repo)
  )
}
export const alphaWorkspace = makeWorktree('repo-alpha::/tmp/alpha', 'alpha', {
  repoId: 'repo-alpha'
})
export const betaWorkspace = makeWorktree('repo-beta::/tmp/beta', 'beta', { repoId: 'repo-beta' })
export const allWorkspaces = [alphaWorkspace, betaWorkspace]
