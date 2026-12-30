import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))

import { getProjectIdForProviderIdentity } from '#shared/project/host-setup/project-host-setup-projection'
import type { Repo } from '#shared/repository/repo-types'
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
} from '../../workspaces/catalog/project-add-claims'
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

function fromClient(repo: string, clone = false): Promise<unknown> {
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
    // The clone finds the folder that a plain Add project saved while it ran.
    cloneRepo: addFromDesktop,
    notifyWorktreesChanged: () => undefined,
    countLiveTerminalsForRepo: () => 0
  })
  return clone
    ? setups.setupClone({ ...setupArgs(repo), url: 'unused', destination: sandbox })
    : setups.setupExistingFolder(setupArgs(repo))
}

async function addFromDesktop(): Promise<Repo> {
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
  return store.getRepos()[0]
}

describe.each([
  { side: 'desktop', setUp: fromDesktop },
  { side: 'client', setUp: fromClient }
])('a failed setup from the $side', ({ setUp }) => {
  it.each([
    { other: 'desktop', setUpOther: fromDesktop },
    { other: 'client', setUpOther: fromClient }
  ])('keeps the project a $other setup linked meanwhile', async ({ setUpOther }) => {
    duringMetadata = () => setUpOther('app')
    await expect(setUp('other')).rejects.toThrow('does not match the selected project')
    expect(store.getProjects().map((project) => project.id)).toEqual(['github:acme/app'])
  })

  it('keeps the project a plain Add project found meanwhile', async () => {
    duringMetadata = addFromDesktop
    await expect(setUp('other')).rejects.toThrow('does not match the selected project')
    expect(store.getRepos()).toMatchObject([{ path: folder }])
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

it('a failed clone setup keeps the project a plain Add project saved during the clone', async () => {
  await expect(fromClient('other', true)).rejects.toThrow('does not match the selected project')
  expect(store.getRepos()).toMatchObject([{ path: folder }])
})

it('a plain add saves its project again when a setup removes it before the add returns', async () => {
  await runProjectAdd(async (setup) => {
    const added = await addLocalRepoFromPath(store, folder)
    if ('error' in added) {
      throw new Error(added.error)
    }
    holdProjectRow(store, added.repo, true, setup)
    await keepAddedProject(store, async () => {
      releaseProjectRow(store, added.repo, setup)
      expect(store.getRepos()).toEqual([])
      return added.repo
    })
  })
  expect(store.getRepos()).toMatchObject([{ path: folder }])
})
