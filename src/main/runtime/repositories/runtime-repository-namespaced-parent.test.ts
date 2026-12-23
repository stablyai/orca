// A project created or cloned under a `\\?\UNC\wsl.localhost\…` parent is made and saved at the plain
// UNC spelling every WSL path check, watcher and duplicate check reads.
import type * as NodePath from 'node:path'
import type * as RepoClonePath from '../../git/repositories/cloning/repo-clone-path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeStore } from '../construction/runtime-store-contract'

const made = vi.hoisted((): string[] => [])
vi.mock('node:path', async (importOriginal) => {
  const { win32 } = await importOriginal<typeof NodePath>()
  return { ...win32, default: win32 }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<object>()
  const fake = {
    ...actual,
    stat: async () => {
      throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    },
    mkdir: async (target: string) => {
      made.push(target)
    }
  }
  return { ...fake, default: fake }
})
vi.mock('../../git/repositories/cloning/repo-clone-path', async (importOriginal) => {
  const actual = await importOriginal<typeof RepoClonePath>()
  return {
    ...actual,
    getSavedProjectPathKeys: async (path: string) => [actual.getClonePathComparisonKey(path)]
  }
})
vi.mock('../../filesystem/ensure-directory', () => ({ ensureDirectory: async () => {} }))
vi.mock('./windows-drive-folder-exemption', () => ({ refuseWindowsDriveProject: async () => {} }))
vi.mock('../../repository-icons/repo-icon-autodetect', () => ({
  detectRepoLocalMetadata: async () => ({})
}))
vi.mock('../../workspaces/creation/worktree-root-preparation', () => ({
  prepareLocalWorktreeRootForRepo: async () => undefined
}))

import { RuntimeRepositoryRegistrationController } from './runtime-repository-registration-controller'
import { deriveValidatedClonePath } from '../../git/repositories/cloning/repo-clone-path'

const platform = process.platform
const parent = '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\me'

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  made.length = 0
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

const controllerFor = (repos: Repo[]) => {
  const store = {
    getRepos: () => repos,
    getRepo: (id: string) => repos.find((repo) => repo.id === id),
    addRepo: (repo: Repo) => repos.push(repo),
    getSettings: () => ({})
  }
  return new RuntimeRepositoryRegistrationController({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a folder create reaches only these store members.
    getStore: () => store as unknown as RuntimeStore,
    invalidateResolvedWorktrees: () => {},
    invalidateWorktreeScan: () => {},
    notifyReposChanged: () => {}
  })
}

it('creates and saves a folder project under a namespaced parent at its plain UNC path', async () => {
  const result = await controllerFor([]).create(parent, 'notes', 'folder')

  expect(result).toMatchObject({ repo: { path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\notes' } })
  expect(made).toEqual(['\\\\wsl.localhost\\Ubuntu\\home\\me\\notes'])
})

it('clones under a namespaced parent at its plain UNC path', () => {
  expect(
    deriveValidatedClonePath({ url: 'https://example.com/acme/app.git', destination: parent })
  ).toBe('\\\\wsl.localhost\\Ubuntu\\home\\me\\app')
})

it('finds a project still saved at the namespaced path instead of adding a second row', async () => {
  const saved: Repo = {
    id: 'notes',
    path: `${parent}\\notes`,
    displayName: 'notes',
    badgeColor: '#000',
    addedAt: 0,
    kind: 'folder'
  }
  const repos = [saved]

  const result = await controllerFor(repos).create(parent, 'notes', 'folder')

  expect(result).toEqual({ repo: saved })
  expect(repos).toEqual([saved])
  expect(made).toEqual([])
})
