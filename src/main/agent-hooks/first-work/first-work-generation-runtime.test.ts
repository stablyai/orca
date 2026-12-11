import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type {
  GlobalWindowsRuntimeDefault,
  LocalWindowsRuntimePreference
} from '../../../shared/execution-host/project-runtime-preference'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  multiRepoFolder,
  multiRepoFolderStore
} from '../../../shared/folder-workspaces/multi-repo-folder.test-fixture'
import { firstWorkGenerationRuntime } from './first-work-generation-runtime'

const originalPlatform = process.platform

function storeFor(
  repoPath: string,
  preference: LocalWindowsRuntimePreference,
  globalDefault?: GlobalWindowsRuntimeDefault
) {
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
    getSettings: () => (globalDefault ? { localWindowsRuntimeDefault: globalDefault } : {})
  }
}

describe('firstWorkGenerationRuntime', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  })

  it('routes a Windows-path project with a WSL runtime into its distro', () => {
    const store = storeFor('C:\\src\\repo', { kind: 'wsl', distro: 'Ubuntu' })

    expect(firstWorkGenerationRuntime(store, 'repo-1::C:\\src\\worktrees\\nautilus')).toEqual({
      kind: 'wsl',
      distro: 'Ubuntu'
    })
  })

  it('keeps a WSL-path worktree on the host when its project uses the Windows runtime', () => {
    const repoPath = '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo'
    const store = storeFor(repoPath, { kind: 'windows-host' })

    expect(firstWorkGenerationRuntime(store, `repo-1::${repoPath}-nautilus`)).toEqual({
      kind: 'host'
    })
  })

  it('reports a runtime that needs repair instead of naming on the host', () => {
    const store = storeFor(
      'C:\\src\\repo',
      { kind: 'inherit-global' },
      { kind: 'wsl', distro: null }
    )

    expect(firstWorkGenerationRuntime(store, 'repo-1::C:\\src\\worktrees\\nautilus')).toEqual({
      kind: 'repair-required',
      error: expect.stringContaining('wsl-distro-required')
    })
  })

  it('routes a local folder workspace on a WSL runtime into its distro', () => {
    expect(
      firstWorkGenerationRuntime(
        multiRepoFolderStore('Debian'),
        folderWorkspaceKey(multiRepoFolder.id)
      )
    ).toEqual({ kind: 'wsl', distro: 'Debian' })
  })

  it('names an SSH folder workspace as before, without throwing on every turn', () => {
    const store = {
      ...multiRepoFolderStore('Debian'),
      getFolderWorkspaces: () => [{ ...multiRepoFolder, connectionId: 'ssh-1' }]
    }

    expect(firstWorkGenerationRuntime(store, folderWorkspaceKey(multiRepoFolder.id))).toEqual({
      kind: 'host'
    })
  })
})
