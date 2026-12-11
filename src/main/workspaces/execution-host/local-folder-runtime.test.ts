import { afterEach, expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  multiRepoFolder,
  multiRepoFolderState
} from '../../../shared/folder-workspaces/multi-repo-folder.test-fixture'
import { resolveLocalMultiRepoFolderRuntime } from './local-folder-runtime'

// Discovery last saw a different distro than the folder's share names.
vi.mock('../../wsl/discovery/wsl-availability', () => ({
  hasCachedWslAvailability: () => true,
  getCachedWslAvailability: () => true
}))
vi.mock('../../wsl/discovery/distro-catalog', () => ({
  hasCachedWslDistros: () => true,
  getCachedWslDistros: () => ['Debian']
}))

const originalPlatform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

/** Like the real Store, its methods read their catalog through `this`. */
class CatalogStore {
  readonly #folder: FolderWorkspace
  readonly #repos: Repo[]
  readonly #projects: Project[] = []
  readonly #settings = { localWindowsRuntimeDefault: { kind: 'windows-host' as const } }
  constructor(root: string) {
    this.#folder = { ...multiRepoFolder, folderPath: root }
    this.#repos = multiRepoFolderState.repos.map((repo) => ({
      ...repo,
      path: `${root}\\${repo.id}`
    }))
  }
  getSettings() {
    return this.#settings
  }
  getProjects() {
    return this.#projects
  }
  getRepos() {
    return this.#repos
  }
  getFolderWorkspaces() {
    return [this.#folder]
  }
  getProjectGroups() {
    return multiRepoFolderState.projectGroups
  }
}

it('resolves a multi-repo folder through a store whose methods need their receiver', () => {
  expect(
    resolveLocalMultiRepoFolderRuntime(new CatalogStore('C:\\dev\\mono'), multiRepoFolder.id)
  ).toMatchObject({ status: 'resolved' })
})

it('runs a multi-repo folder on a WSL share in its distro, whatever discovery last cached', () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const store = new CatalogStore('\\\\wsl.localhost\\Ubuntu\\home\\dev\\mono')
  expect(resolveLocalMultiRepoFolderRuntime(store, multiRepoFolder.id)).toMatchObject({
    status: 'resolved',
    runtime: { kind: 'wsl', distro: 'Ubuntu' }
  })
})
