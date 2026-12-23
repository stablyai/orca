// Perf contract (follow-up to #74679 / #74913): repeated route lookups across known repos
// build the route index once per store snapshot and perform zero filesystem fallback calls.
import { expect, it, vi } from 'vitest'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { composeWorktreeId } from '../../../shared/worktree/id'
import { createProjectRuntimeGitRouter } from './project-runtime-git-router'

it.each([20, 200])(
  'builds the route index once and touches zero fs hooks across %i repos and child lookups',
  (repoCount) => {
    const repos: Repo[] = []
    const projects: Project[] = []
    const worktreeMeta: Record<string, unknown> = {}

    for (let i = 0; i < repoCount; i += 1) {
      const id = `repo-${i}`
      const path = `C:\\code\\org\\repo-${i}`
      repos.push({ id, path, displayName: id, badgeColor: '#000000', addedAt: 0, kind: 'git' })
      projects.push({
        id: `project-${i}`,
        displayName: id,
        badgeColor: '#000000',
        sourceRepoIds: [id],
        localWindowsRuntimePreference: { kind: 'wsl', distro: 'Ubuntu' },
        createdAt: 0,
        updatedAt: 0
      })
      for (let w = 0; w < 10; w += 1) {
        worktreeMeta[composeWorktreeId(id, `C:\\code\\org\\repo-${i}-worktrees\\wt-${w}`)] = {}
      }
    }

    const getRepos = vi.fn(() => repos)
    const getProjects = vi.fn(() => projects)
    const getSettings = vi.fn(() => ({}))
    const getAllWorktreeMeta = vi.fn(() => worktreeMeta)
    const readDotGit = vi.fn(() => null)
    const realpath = vi.fn(() => null)
    const automountRoots = vi.fn(() => [])

    const router = createProjectRuntimeGitRouter(
      { getRepos, getProjects, getSettings, getAllWorktreeMeta },
      { readDotGit, realpath, automountRoots }
    )

    for (const repo of repos) {
      expect(router(repo.path)).toBe('Ubuntu')
      expect(router(`${repo.path}\\packages\\core`)).toBe('Ubuntu')
    }

    expect(getRepos).toHaveBeenCalledTimes(1)
    expect(getProjects).toHaveBeenCalledTimes(1)
    expect(getSettings).toHaveBeenCalledTimes(1)
    expect(getAllWorktreeMeta).toHaveBeenCalledTimes(1)
    expect(readDotGit).toHaveBeenCalledTimes(0)
    expect(realpath).toHaveBeenCalledTimes(0)
    expect(automountRoots).toHaveBeenCalledTimes(0)
  }
)
