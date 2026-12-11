import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { LocalWindowsRuntimePreference } from '../../../shared/execution-host/project-runtime-preference'
import { firstWorkGenerationWslDistro } from './first-work-generation-runtime'

const originalPlatform = process.platform

function storeFor(repoPath: string, preference: LocalWindowsRuntimePreference) {
  const repo: Repo = {
    id: 'repo-1',
    path: repoPath,
    displayName: 'repo',
    badgeColor: '#000000',
    addedAt: 0,
    connectionId: null
  }
  const project: Pick<Project, 'id' | 'sourceRepoIds' | 'localWindowsRuntimePreference'> = {
    id: 'project-1',
    sourceRepoIds: ['repo-1'],
    localWindowsRuntimePreference: preference
  }
  return {
    getRepo: (id: string) => (id === repo.id ? repo : undefined),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime resolution reads only id, sourceRepoIds and localWindowsRuntimePreference.
    getProjects: () => [project as Project],
    getSettings: () => ({})
  }
}

describe('firstWorkGenerationWslDistro', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  })

  it('routes a Windows-path project with a WSL runtime into its distro', () => {
    const store = storeFor('C:\\src\\repo', { kind: 'wsl', distro: 'Ubuntu' })

    expect(firstWorkGenerationWslDistro(store, 'repo-1::C:\\src\\worktrees\\nautilus')).toBe(
      'Ubuntu'
    )
  })

  it('keeps a WSL-path worktree on the host when its project uses the Windows runtime', () => {
    const repoPath = '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo'
    const store = storeFor(repoPath, { kind: 'windows-host' })

    expect(firstWorkGenerationWslDistro(store, `repo-1::${repoPath}-nautilus`)).toBeNull()
  })
})
