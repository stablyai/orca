// A project added as `\\?\UNC\wsl.localhost\...` (CLI `repo add --path`, the repo.add RPC) is stored
// in the plain UNC spelling every WSL path check and watcher reads.
import type * as NodePath from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeStore } from '../construction/runtime-store-contract'

vi.mock('node:path', async (importOriginal) => {
  const { win32 } = await importOriginal<typeof NodePath>()
  return { ...win32, default: win32 }
})
vi.mock('./windows-drive-folder-exemption', () => ({ refuseWindowsDriveProject: async () => {} }))
vi.mock('../../workspaces/catalog/existing-local-folder', () => ({
  assertExistingLocalFolder: async () => {}
}))
vi.mock('../../workspaces/catalog/project-realpath-identity', () => ({
  findProjectAtSameRealPath: async () => undefined
}))
vi.mock('../../repository-icons/repo-icon-autodetect', () => ({
  detectRepoLocalMetadata: async () => ({})
}))
vi.mock('../../workspaces/creation/worktree-root-preparation', () => ({
  prepareLocalWorktreeRootForRepo: async () => undefined
}))

import { RuntimeRepositoryRegistrationController } from './runtime-repository-registration-controller'

const platform = process.platform

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

it.each([
  '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\me\\..\\app',
  '\\\\.\\UNC\\wsl.localhost\\Ubuntu\\home\\me\\..\\app',
  '//?/UNC/wsl.localhost/Ubuntu/home/me/../app'
])('stores namespaced WSL folder %s in its plain UNC spelling', async (requestedPath) => {
  const repos: Repo[] = []
  const store = {
    getRepos: () => repos,
    getRepo: (id: string) => repos.find((repo) => repo.id === id),
    addRepo: (repo: Repo) => repos.push(repo),
    getSettings: () => ({})
  }
  const controller = new RuntimeRepositoryRegistrationController({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a folder registration reaches only these store members.
    getStore: () => store as unknown as RuntimeStore,
    invalidateResolvedWorktrees: () => {},
    invalidateWorktreeScan: () => {},
    notifyReposChanged: () => {}
  })

  const { repo } = await controller.add(requestedPath, 'folder')

  expect(repo.path).toBe('\\\\wsl.localhost\\Ubuntu\\home\\app')
})
