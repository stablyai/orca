import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const detection = vi.hoisted(() => ({ during: async (): Promise<unknown> => undefined }))
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../../repository-icons/repo-icon-autodetect', () => ({
  detectRepoLocalMetadata: async () => {
    const { during } = detection
    detection.during = async () => undefined
    await during()
    return {}
  }
}))

import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import {
  holdProjectRow,
  releaseProjectRow,
  runProjectAdd
} from '../../persistence/tracking-repos/project-add-claims'
import { RuntimeRepositoryCloneController } from '../../runtime/repositories/runtime-repository-clone-controller'
import { RuntimeRepositoryRegistrationController } from '../../runtime/repositories/runtime-repository-registration-controller'
import { RuntimeNestedRepoImport } from '../../runtime/repositories/runtime-nested-repo-import'
import { addLocalRepoFromPath } from './local-repo-registration'
import { registerRepoCloneHandlers } from './repo-clone-lifecycle'
import { registerRepoCreationHandlers } from './repo-creation-handlers'
import { registerNestedRepoImportHandler } from './nested-repo-import-handler'

let sandbox: string
let parent: string
beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-nested-import-')))
  parent = join(sandbox, 'repos')
  await mkdir(parent)
})
afterEach(async () => {
  await closeTestStores()
  await rm(sandbox, { recursive: true, force: true })
})

type ImportArgs = Parameters<RuntimeNestedRepoImport['import']>[0]

function importers(store: Store) {
  let desktop: ((args: ImportArgs) => unknown) | undefined
  registerNestedRepoImportHandler(null, store, () => {}, {
    handle: (_channel, listener) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler ignores its event.
      desktop = (args) => listener({} as never, args)
    }
  })
  const client = new RuntimeNestedRepoImport({
    getStore: () => store,
    invalidateResolvedWorktrees: () => {},
    invalidateWorktreeScan: () => {},
    notifyReposChanged: () => {},
    enqueueRepositoryMetadata: () => {}
  })
  return {
    importFrom: {
      desktop: async (args: ImportArgs) => desktop?.(args),
      client: async (args: ImportArgs) => client.import(args)
    }
  }
}

it.each([
  { mode: 'separate', kind: 'git', folder: 'api' },
  { mode: 'project', kind: 'folder', folder: '' }
] as const)(
  'saves one project when the same folder is added during a $mode import',
  async ({ mode, kind, folder }) => {
    const api = join(parent, 'api')
    await mkdir(api)
    execFileSync('git', ['init', '--quiet', api])
    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
    detection.during = () => addLocalRepoFromPath(store, join(parent, folder), kind)

    const result = await importers(store).importFrom.desktop({
      parentPath: parent,
      groupName: '',
      projectPaths: [api],
      mode
    })

    expect(store.getRepos()).toHaveLength(1)
    expect(result).toMatchObject({
      importedCount: 0,
      alreadyKnownCount: 1,
      projects: [{ projectId: store.getRepos()[0].id }]
    })
  }
)

it.each(['desktop', 'client'] as const)(
  'keeps the project a %s import found when the setup that saved it fails',
  async (side) => {
    const api = join(parent, 'api')
    await mkdir(api)
    execFileSync('git', ['init', '--quiet', api])
    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
    const { importFrom } = importers(store)

    await runProjectAdd(async (setup) => {
      const saved = await addLocalRepoFromPath(store, api)
      if ('error' in saved) {
        throw new Error(saved.error)
      }
      holdProjectRow(store, saved.repo, true, setup)
      await importFrom[side]({
        parentPath: parent,
        groupName: '',
        projectPaths: [api],
        mode: 'separate'
      })
      releaseProjectRow(store, saved.repo, setup)
    })

    expect(store.getRepos()).toMatchObject([{ path: api }])
  }
)

it('puts a desktop and a client import of one folder into one group', async () => {
  const api = join(parent, 'api')
  await mkdir(api)
  execFileSync('git', ['init', '--quiet', api])
  const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
  const { importFrom } = importers(store)
  const mode = 'group' as const
  const args = { parentPath: parent, groupName: 'shop', projectPaths: [api], mode }

  await Promise.all([importFrom.client(args), importFrom.desktop(args), importFrom.desktop(args)])

  expect(store.getProjectGroups()).toHaveLength(1)
  expect(store.getRepos()).toMatchObject([{ projectGroupId: store.getProjectGroups()[0].id }])
})

it.each(['desktop create', 'client create', 'desktop clone', 'client clone'] as const)(
  'saves one project when the same folder is added during a %s',
  async (action) => {
    const source = join(sandbox, 'source')
    execFileSync('git', ['init', '--quiet', source])
    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
    const desktop = new Map<string, (args: unknown) => unknown>()
    const register = {
      handle: (channel: string, listener: (event: never, args: never) => unknown) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers only read the sender for clone progress.
        const event = { sender: { isDestroyed: () => true, send: () => {} } } as never
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each call below passes its channel's arguments.
        desktop.set(channel, (args) => listener(event, args as never))
      }
    }
    registerRepoCreationHandlers(null, store, () => {}, register)
    registerRepoCloneHandlers(null, store, () => {}, register)
    const deps = {
      getStore: () => store,
      invalidateResolvedWorktrees: () => {},
      invalidateWorktreeScan: () => {},
      notifyReposChanged: () => {}
    }
    const kind = action.endsWith('create') ? 'folder' : 'git'
    detection.during = () => addLocalRepoFromPath(store, join(parent, 'api'), kind)

    await {
      'desktop create': () =>
        desktop.get('repos:create')?.({ parentPath: parent, name: 'api', kind }),
      'client create': () =>
        new RuntimeRepositoryRegistrationController(deps).create(parent, 'api', kind),
      'desktop clone': () =>
        desktop.get('repos:clone')?.({ url: source, destination: parent, folderName: 'api' }),
      'client clone': () =>
        new RuntimeRepositoryCloneController(deps).clone(source, parent, undefined, 'api')
    }[action]()

    expect(store.getRepos()).toMatchObject([{ path: join(parent, 'api') }])
  }
)
