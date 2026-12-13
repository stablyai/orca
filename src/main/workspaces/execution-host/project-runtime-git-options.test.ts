import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Project } from '../../../shared/project/project-types'
import { getLocalProjectWorktreeGitOptions } from './project-runtime-git-options'

const originalPlatform = process.platform

function storeWith(repo: Repo) {
  return {
    getProjects: (): Project[] => [
      {
        id: 'project-1',
        displayName: 'proj',
        badgeColor: '#000000',
        sourceRepoIds: [repo.id],
        createdAt: 0,
        updatedAt: 0
      }
    ],
    getRepo: () => repo,
    getSettings: () => ({
      localWindowsRuntimeDefault: { kind: 'wsl' as const, distro: 'Ubuntu' }
    })
  }
}

function repoAt(path: string): Repo {
  return { id: 'repo-1', path, displayName: 'proj', badgeColor: '#000000', addedAt: 0, kind: 'git' }
}

describe('getLocalProjectWorktreeGitOptions with a WSL default runtime', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
  })

  it("does not name the default distro for a checkout in another distro's UNC share", () => {
    const repo = repoAt('\\\\wsl.localhost\\Debian\\home\\me\\proj')

    expect(getLocalProjectWorktreeGitOptions(storeWith(repo), repo)).toEqual({})
  })

  it('keeps the distro for a checkout in its own UNC share, matched case-insensitively', () => {
    const repo = repoAt('\\\\wsl$\\ubuntu\\home\\me\\proj')

    expect(getLocalProjectWorktreeGitOptions(storeWith(repo), repo)).toEqual({
      wslDistro: 'Ubuntu'
    })
  })

  it('runs a Windows-drive checkout in the default distro', () => {
    const repo = repoAt('C:\\code\\proj')

    expect(getLocalProjectWorktreeGitOptions(storeWith(repo), repo)).toEqual({
      wslDistro: 'Ubuntu'
    })
  })
})
