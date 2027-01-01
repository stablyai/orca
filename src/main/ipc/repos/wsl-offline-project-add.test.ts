import type * as FsPromises from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The Windows drive folder these adds reach through a distro.
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return {
    ...fs,
    stat: (path: string) => fs.stat(path === 'C:\\src\\app' ? process.cwd() : path)
  }
})

import type { Repo } from '#shared/repository/repo-types'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  setWslBridgeOfflineProjectRoots,
  wslBridgeOfflineProjectRoots
} from '../../wsl/host-lifecycle/wsl-bridge-offline'
import {
  admitClonePath,
  admitNestedImport
} from '../../wsl/host-lifecycle/wsl-offline-project-admission'
import { RuntimeProjectGroupController } from '../../runtime/repositories/runtime-project-group-controller'
import { ManagedWorktreeCreation } from '../../runtime/workspaces/creation/managed-worktree-creation'
import { registerWorktreeCreateHandlers } from '../worktrees/create/register-worktree-create-handlers'
import { addLocalRepoFromPath } from './local-repo-registration'

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const DISTRO_FOLDER = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app'

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})
afterEach(async () => {
  Object.defineProperty(process, 'platform', platform)
  resetWslBridgeOfflineForTests()
  await closeTestStores()
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused create reads only what each stub holds.
const stub = (parts: object = {}) => parts as never

function workspaceCreates(store: Store, repo: Repo) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  registerWorktreeCreateHandlers(
    stub({ store, mainWindow: null, runtime: { parts: { workspaces: {} } } }),
    stub({ handle: handlers.set.bind(handlers) }),
    stub()
  )
  const managed = new ManagedWorktreeCreation(
    stub({ requireStore: () => store, resolveRepo: async () => repo, getLifecycle: () => null }),
    stub(),
    stub(),
    stub(),
    stub()
  )
  return {
    fromWindow: () => handlers.get('worktrees:create')?.({}, { repoId: repo.id, name: 'task' }),
    fromClient: () => managed.create({ repoSelector: `id:${repo.id}`, name: 'task' })
  }
}

it('saves a distro folder only while the bridge is online, and still finds it afterwards', async () => {
  const store = createSqliteTestStore(Store)
  noteWslBridgeOffline(true)
  expect(await addLocalRepoFromPath(store, DISTRO_FOLDER, 'folder')).toEqual({
    error:
      "Orca can't add projects in WSL distro 'Ubuntu' from Windows anymore. Add /home/dev/app on the Ubuntu host instead. No Ubuntu host yet? In Orca on the Windows PC, choose Add Project and pick this folder."
  })
  expect(store.getRepos()).toEqual([])

  noteWslBridgeOffline(false)
  await addLocalRepoFromPath(store, DISTRO_FOLDER, 'folder')
  noteWslBridgeOffline(true)
  expect(await addLocalRepoFromPath(store, DISTRO_FOLDER, 'folder')).toMatchObject({
    alreadyExisted: true,
    repo: { path: DISTRO_FOLDER }
  })
})

it('saves a Windows folder picked through any distro once, at its drive path', async () => {
  const store = createSqliteTestStore(Store)
  noteWslBridgeOffline(true)
  for (const distro of ['Ubuntu', 'Debian']) {
    await addLocalRepoFromPath(store, `\\\\wsl.localhost\\${distro}\\mnt\\c\\src\\app`, 'folder')
  }
  expect(store.getRepos().map((repo) => repo.path)).toEqual(['C:\\src\\app'])
  expect(
    await addLocalRepoFromPath(store, '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\gone', 'folder')
  ).toEqual({
    error:
      "Orca can't open Windows folders through WSL distro 'Ubuntu' anymore. Add C:\\gone instead."
  })
})

it('finds a Windows folder saved through a distro again, under either spelling of that share', async () => {
  const store = createSqliteTestStore(Store)
  const saved = '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src\\app'
  await addLocalRepoFromPath(store, saved, 'folder')
  noteWslBridgeOffline(true)
  for (const picked of [saved, '\\\\wsl$\\Ubuntu\\mnt\\c\\src\\app']) {
    expect(await addLocalRepoFromPath(store, picked, 'folder')).toMatchObject({
      alreadyExisted: true,
      repo: { path: saved }
    })
  }
  expect(store.getRepos()).toHaveLength(1)
})

it('writes nothing into a distro project that is already saved', async () => {
  const store = createSqliteTestStore(Store)
  await addLocalRepoFromPath(store, DISTRO_FOLDER, 'folder')
  const [saved] = store.getRepos()
  store.updateRepo(saved, {
    gitRemoteIdentity: {
      canonicalKey: 'github.com/acme/app',
      remoteName: 'origin',
      remoteUrl: 'https://github.com/acme/app.git'
    }
  })
  noteWslBridgeOffline(true)
  const cloneOf = (url: string) => admitClonePath(store, DISTRO_FOLDER, url)
  expect((await cloneOf('https://github.com/acme/app')).saved?.id).toBe(saved.id)
  await expect(cloneOf('ssh://git@ssh.github.com:443/acme/app.git')).resolves.toMatchObject({
    saved: { gitRemoteIdentity: { canonicalKey: 'github.com/acme/app' } }
  })
  await expect(cloneOf('https://github.com/acme/other')).rejects.toThrow(
    "Orca can't add projects in WSL distro 'Ubuntu' from Windows anymore."
  )
  await expect(
    admitNestedImport(store, {
      parentPath: DISTRO_FOLDER,
      projectPaths: [`${DISTRO_FOLDER}\\api`]
    })
  ).rejects.toThrow("Orca can't add projects in WSL distro 'Ubuntu' from Windows anymore.")
  expect(() => store.addRepo({ ...saved, id: 'other' })).toThrow(
    "Orca can't add projects in WSL distro 'Ubuntu' from Windows anymore."
  )
})

it('uses the drive path once a folder is saved there, also for an import below it', async () => {
  const store = createSqliteTestStore(Store)
  const share = '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src\\app'
  await addLocalRepoFromPath(store, share, 'folder')
  noteWslBridgeOffline(true)
  await addLocalRepoFromPath(store, 'C:\\src\\app', 'folder')
  expect(await addLocalRepoFromPath(store, share, 'folder')).toMatchObject({
    alreadyExisted: true,
    repo: { path: 'C:\\src\\app' }
  })
  const { args, savedThroughWsl } = await admitNestedImport(store, {
    parentPath: share,
    projectPaths: [`${share}\\api`]
  })
  expect(args).toEqual({ parentPath: 'C:\\src\\app', projectPaths: ['C:\\src\\app\\api'] })
  expect(savedThroughWsl(args.parentPath, 'folder')).toMatchObject({ path: 'C:\\src\\app' })
  expect(savedThroughWsl(args.parentPath, 'git')).toBeUndefined()
})

it('saves no workspace in an offline distro project, from the window, a client or a project group', async () => {
  const store = createSqliteTestStore(Store)
  await addLocalRepoFromPath(store, DISTRO_FOLDER, 'folder')
  const [repo] = store.getRepos()
  const group = store.createProjectGroup({
    name: 'dev',
    parentPath: '\\\\wsl.localhost\\Ubuntu\\home\\dev',
    createdFrom: 'manual'
  })
  setWslBridgeOfflineProjectRoots(() => wslBridgeOfflineProjectRoots(store))
  noteWslBridgeOffline(true)

  const { fromWindow, fromClient } = workspaceCreates(store, repo)
  const groups = new RuntimeProjectGroupController(
    stub({ getStore: () => store, notifyReposChanged: () => {} })
  )
  for (const create of [
    fromWindow,
    fromClient,
    () => groups.createFolderWorkspace({ projectGroupId: group.id, name: 'task' })
  ]) {
    await expect(create()).rejects.toThrow("WSL_BRIDGE_OFFLINE 'Ubuntu'")
  }
  expect(Object.keys(store.getAllWorktreeMeta())).toEqual([])
  expect(store.getFolderWorkspaces()).toEqual([])
})

it('creates no worktree of a Windows project inside an offline distro', async () => {
  const store = createSqliteTestStore(Store)
  const location = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\trees'
  const repo: Repo = {
    id: 'drive',
    path: 'C:\\src\\app',
    displayName: 'app',
    badgeColor: '#000',
    addedAt: 1,
    kind: 'git',
    worktreeBasePath: location
  }
  store.addRepo(repo)
  noteWslBridgeOffline(true)
  const { fromWindow, fromClient } = workspaceCreates(store, repo)
  for (const create of [fromWindow, fromClient]) {
    await expect(create()).rejects.toThrow(
      `New worktrees go to ${location}, which is inside Ubuntu and offline. Change Worktree location in the project's settings.`
    )
  }
  store.updateRepo(repo, { worktreeBasePath: '' })
  store.updateSettings({ workspaceDir: location })
  await expect(fromWindow()).rejects.toThrow('Change Workspace directory in General settings.')
})
