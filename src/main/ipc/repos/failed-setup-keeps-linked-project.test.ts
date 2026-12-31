import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const github = vi.hoisted((): { parentOfOrigin: { owner: string; repo: string } | null } => ({
  parentOfOrigin: null
}))

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../../github/client/fetch/repo-slug-upstream', () => ({
  fetchGitHubForkParent: async () => github.parentOfOrigin
}))

import { getProjectIdForProviderIdentity } from '#shared/project/host-setup/project-host-setup-projection'
import type { ProjectHostSetupExistingFolderArgs } from '#shared/project/project-types'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { RuntimeProjectHostSetupController } from '../../runtime/repositories/runtime-project-host-setup-controller'
import { RuntimeRepositoryRegistrationController } from '../../runtime/repositories/runtime-repository-registration-controller'
import {
  holdProjectRow,
  keepAddedProject,
  releaseProjectRow,
  runProjectAdd
} from '../../persistence/tracking-repos/project-add-claims'
import { addLocalRepoFromPath } from './local-repo-registration'
import { registerRepoCreationHandlers } from './repo-creation-handlers'
import { registerProjectHostSetupHandlers } from './project-host-setup-handlers'

let sandbox: string
let folder: string
let store: Store
let duringMetadata: () => Promise<unknown>

beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-failed-setup-')))
  folder = join(sandbox, 'app')
  await mkdir(folder)
  execFileSync('git', ['init', '--quiet', folder])
  execFileSync('git', ['-C', folder, 'remote', 'add', 'origin', 'https://github.com/acme/app.git'])
  store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
  store.updateSettings({ workspaceDir: join(sandbox, 'workspaces') })
  duringMetadata = async () => undefined
  github.parentOfOrigin = null
})
afterEach(async () => {
  await closeTestStores()
  await rm(sandbox, { recursive: true, force: true })
})

const metadata = {
  enqueueRepositoryMetadata: () => undefined,
  resolveRepositoryMetadata: async () => {
    const during = duringMetadata
    duringMetadata = async () => undefined
    await during()
    return false
  },
  proveOriginIsNotFork: async () => false
}

function setupArgs(repo: string): ProjectHostSetupExistingFolderArgs {
  const projectProviderIdentity = { provider: 'github', owner: 'acme', repo } as const
  return {
    projectId: getProjectIdForProviderIdentity(projectProviderIdentity),
    projectProviderIdentity,
    hostId: 'local',
    path: folder,
    kind: 'git'
  }
}

function fromDesktop(repo: string): Promise<unknown> {
  let setUp: ((args: unknown) => unknown) | undefined
  registerProjectHostSetupHandlers(null, store, metadata, {
    handle: (channel, listener) => {
      if (channel === 'projectHostSetups:setupExistingFolder') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler ignores its event.
        setUp = (args) => listener({} as never, args)
      }
    }
  })
  return Promise.resolve(setUp?.(setupArgs(repo)))
}

function fromClient(repo: string): Promise<unknown> {
  const catalog = {
    getStore: () => store,
    invalidateResolvedWorktrees: () => undefined,
    invalidateWorktreeScan: () => undefined,
    notifyReposChanged: () => undefined
  }
  const registrations = new RuntimeRepositoryRegistrationController(catalog)
  const setups = new RuntimeProjectHostSetupController({
    ...catalog,
    ...metadata,
    listRepos: () => store.getRepos(),
    addRepo: ({ path, hostId }, kind) => registrations.add(path, kind, hostId),
    cloneRepo: () => Promise.reject(new Error('unused')),
    notifyWorktreesChanged: () => undefined,
    countLiveTerminalsForRepo: () => 0
  })
  return setups.setupExistingFolder(setupArgs(repo))
}

async function addFromDesktop(): Promise<void> {
  let add: ((args: unknown) => unknown) | undefined
  registerRepoCreationHandlers(null, store, () => undefined, {
    handle: (channel, listener) => {
      if (channel === 'repos:add') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler ignores its event.
        add = (args) => listener({} as never, args)
      }
    }
  })
  await add?.({ path: folder })
}

describe.each([
  { side: 'desktop', setUp: fromDesktop, setUpOther: fromClient },
  { side: 'client', setUp: fromClient, setUpOther: fromDesktop }
])('a failed setup from the $side', ({ setUp, setUpOther }) => {
  it('keeps the project that another setup linked meanwhile', async () => {
    duringMetadata = () => setUpOther('app')
    await expect(setUp('other')).rejects.toThrow('does not match the selected project')
    expect(store.getProjects().map((project) => project.id)).toEqual(['github:acme/app'])
  })

  it('keeps the project that a plain Add project found meanwhile', async () => {
    duringMetadata = addFromDesktop
    await expect(setUp('other')).rejects.toThrow('does not match the selected project')
    expect(store.getRepos()).toMatchObject([{ path: folder }])
  })

  it('does not break a setup of the same folder that is still running', async () => {
    duringMetadata = () => expect(setUp('other')).rejects.toThrow('does not match')
    await setUpOther('app')
    expect(store.getProjects().map((project) => project.id)).toEqual(['github:acme/app'])
  })

  it('keeps the project that project settings linked meanwhile', async () => {
    const linkedFolderProjectId = 'github:acme/app'
    duringMetadata = async () => store.updateRepo(store.getRepos()[0], { linkedFolderProjectId })
    await expect(setUp('other')).rejects.toThrow()
    expect(store.getRepos()).toMatchObject([{ path: folder, linkedFolderProjectId }])
  })

  it('removes its own project, also after saving the link', async () => {
    await expect(setUp('other')).rejects.toThrow('does not match the selected project')
    expect(store.getRepos()).toEqual([])

    const projects = vi.spyOn(store, 'getProjects').mockReturnValue([])
    await expect(setUp('app')).rejects.toThrow('without a project record')
    projects.mockRestore()
    expect(store.getRepos()).toEqual([])
  })
})

it.each([
  { after: 'nobody saved it again', addLater: async () => undefined },
  { after: 'another add saved it again', addLater: addFromDesktop }
])(
  'a plain add answers with the one saved project when a setup removed it and $after',
  async (c) => {
    await runProjectAdd(async (setup) => {
      const added = await addLocalRepoFromPath(store, folder)
      if ('error' in added) {
        throw new Error(added.error)
      }
      holdProjectRow(store, added.repo, true, setup)
      const answer = await keepAddedProject(store, async () => {
        releaseProjectRow(store, added.repo, setup)
        expect(store.getRepos()).toEqual([])
        await c.addLater()
        return added.repo
      })
      expect(store.getRepos().map((repo) => repo.id)).toEqual([answer.id])
    })
  }
)

it('a Git setup never takes over the plain folder that a later add saved', async () => {
  await runProjectAdd(async (setup) => {
    const added = await addLocalRepoFromPath(store, folder)
    if ('error' in added) {
      throw new Error(added.error)
    }
    holdProjectRow(store, added.repo, true, setup)
    releaseProjectRow(store, added.repo, setup)
    await addLocalRepoFromPath(store, folder, 'folder')
    const saved = store.getRepos().map((repo) => repo.id)

    const held = holdProjectRow(store, added.repo, true, setup)
    expect(held).toMatchObject({ kind: 'git', gitRemoteIdentity: added.repo.gitRemoteIdentity })
    releaseProjectRow(store, held, setup)
    expect(store.getRepos().map((repo) => repo.id)).toEqual(saved)
    expect(store.getRepos()).toMatchObject([{ path: folder, kind: 'folder' }])
  })
})

it.each([
  { side: 'desktop', setUp: fromDesktop },
  { side: 'client', setUp: fromClient }
])('a Git setup from the $side checks the remote of a saved plain folder', async ({ setUp }) => {
  await addLocalRepoFromPath(store, folder, 'folder')
  const [saved] = structuredClone(store.getRepos())

  await expect(setUp('other')).rejects.toThrow('points at acme/app, not acme/other')
  expect(store.getRepos()).toEqual([saved])

  await setUp('app')
  expect(store.getRepos()).toMatchObject([{ id: saved.id, kind: 'folder' }])
  expect(store.getProjects().map((project) => project.id)).toEqual(['github:acme/app'])

  await expect(setUp('other')).rejects.toThrow('points at acme/app, not acme/other')
  expect(store.getProjects().map((project) => project.id)).toEqual(['github:acme/app'])
})

it.each([
  { side: 'desktop', setUp: fromDesktop },
  { side: 'client', setUp: fromClient }
])(
  'a Git setup from the $side links a fork saved as a plain folder to itself or its parent',
  async (c) => {
    await addLocalRepoFromPath(store, folder, 'folder')
    github.parentOfOrigin = { owner: 'acme', repo: 'parent' }

    await expect(c.setUp('other')).rejects.toThrow('points at acme/app, not acme/other')
    await c.setUp('parent')
    expect(store.getProjects().map((project) => project.id)).toEqual(['github:acme/parent'])

    const parentUrl = 'https://github.com/acme/parent.git'
    execFileSync('git', ['-C', folder, 'remote', 'add', 'upstream', parentUrl])
    await c.setUp('app')
    expect(store.getProjects().map((project) => project.id)).toEqual(['github:acme/app'])
    await expect(c.setUp('other')).rejects.toThrow('points at acme/parent, not acme/other')
  }
)
