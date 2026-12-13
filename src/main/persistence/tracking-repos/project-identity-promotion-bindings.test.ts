import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  closeTestStores,
  createStore,
  makeProject,
  makeRepo,
  readPersistedState,
  testState,
  writeDataFile
} from '../persistence-test-harness'
import { makeTestBot } from '../../../shared/bots/bot.test-fixture'
import { resolveBotProjectContext } from '../../../shared/bots/bot-project-context'
import { resolveBotProjectRuntimeEnv } from '../../bots/bot-project-runtime-env'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Project } from '../../../shared/project/project-types'
import type { Bot } from '../../../shared/bot-types'
import type { Store } from '../loading-store/store'
import { getHostProjectSecretBindingStore } from '../../credentials/project-secrets/host-project-secret-binding-store'
import { moveStrandedHostLocalProjectSecrets } from '../../credentials/project-secrets/move-host-local-project-secrets'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const PRIOR_ID = 'repo:repo-1'
const PROMOTED_ID = 'github:acme/api'
const UPSTREAM = { owner: 'acme', repo: 'api' }
const SECRET_ENV_NAME = 'ORCA_TEST_PROMOTED_PROJECT_SECRET'

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-project-promotion-'))
  // Host secret bindings live in this profile's user data folder.
  installFakeAppEnvironment({ getPath: () => testState.dir })
  initOrcaProfilePaths()
  vi.stubEnv(SECRET_ENV_NAME, 'granted-value')
  writeSecretBindingTo(PRIOR_ID)
})

function writeSecretBindingTo(projectId: string): void {
  writeFileSync(
    join(testState.dir, 'project-secret-bindings.json'),
    JSON.stringify({
      version: 1,
      bindings: [
        {
          projectId,
          hostId: 'local',
          name: 'API_KEY',
          value: { kind: 'host-env', envVarName: SECRET_ENV_NAME },
          updatedAt: 1
        }
      ],
      sealedBlobs: {}
    })
  )
}

async function secretNamesBoundTo(projectId: string): Promise<string[]> {
  const summaries = await getHostProjectSecretBindingStore().listSummaries(projectId)
  return summaries.map((entry) => entry.name)
}

afterEach(async () => {
  vi.unstubAllEnvs()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

const config = { secretDeclarations: [{ name: 'API_KEY', required: true }] }
const priorProject = makeProject({
  id: PRIOR_ID,
  displayName: 'api',
  sourceRepoIds: ['repo-1'],
  config
})

function writeProfileBoundTo(
  repos: Repo[],
  projects: Project[] = [priorProject],
  extraBots: Bot[] = []
): void {
  writeDataFile({
    schemaVersion: 1,
    repos,
    projects,
    projectGroups: [{ id: 'group-1', name: 'Tasks', parentPath: testState.dir }],
    folderWorkspaces: [
      { id: 'task-1', projectGroupId: 'group-1', projectId: PRIOR_ID, name: 'Task' }
    ],
    worktreeMeta: {},
    settings: {},
    ui: {},
    githubCache: { pr: {}, issue: {} },
    workspaceSession: {},
    botsPermissionDefaultMigrated: true,
    bots: [
      makeTestBot({ id: 'bound', projectId: PRIOR_ID, projectSecretGrants: ['API_KEY'] }),
      makeTestBot({ id: 'standalone', folder: 'standalone' }),
      ...extraBots
    ]
  })
}

async function expectBindingsPromoted(store: Store): Promise<void> {
  expect(store.getProjects().map((project) => project.id)).toEqual([PROMOTED_ID])
  const bots = store.getBots()
  expect(bots.map((bot) => [bot.id, bot.projectId])).toEqual([
    ['bound', PROMOTED_ID],
    ['standalone', undefined]
  ])
  expect(
    resolveBotProjectContext({ bot: bots[0]!, projects: store.getProjects(), isOwnerTurn: true })
      .mode
  ).toBe('project')
  expect(store.getFolderWorkspace('task-1')?.projectId).toBe(PROMOTED_ID)
  // The granted secret binding moves with the bot, so an owner turn still runs.
  const runtimeEnv = await resolveBotProjectRuntimeEnv({ bot: bots[0]!, store, isOwnerTurn: true })
  expect(runtimeEnv.env.API_KEY).toBe('granted-value')

  await store.flushAsync()
  const saved = readPersistedState()
  expect(saved.projects.map((project) => project.id)).toEqual([PROMOTED_ID])
  expect(saved.bots?.map((bot) => bot.projectId)).toEqual([PROMOTED_ID, undefined])
  expect(saved.folderWorkspaces.map((workspace) => workspace.projectId)).toEqual([PROMOTED_ID])
}

// A repo gaining a GitHub remote renames its Project; bindings must follow or the bot turns standalone.
it('moves Project bindings when a repo update promotes its Project ID, in the same save', async () => {
  const repo = makeRepo({ id: 'repo-1', path: '/workspace/api' })
  writeProfileBoundTo([repo])
  const store = createStore()
  expect(store.getBots()[0]?.projectId).toBe(PRIOR_ID)
  const written: (readonly string[] | undefined)[] = []
  store.onStateWritten((domains) => written.push(domains))
  const moved = vi.fn()
  store.onProjectIdBindingsMoved(moved)

  store.updateRepo(repo, { upstream: UPSTREAM })

  expect(written[0]).toEqual(expect.arrayContaining(['projects', 'bots', 'folderWorkspaces']))
  expect(moved).toHaveBeenCalledExactlyOnceWith(['bots', 'folderWorkspaces'])
  await expectBindingsPromoted(store)
})

// Load also parses throwaway stores (legacy imports); only the live store's startup moves host secrets.
it('moves Project bindings when a profile loads with a promoted repo', async () => {
  writeProfileBoundTo([makeRepo({ id: 'repo-1', path: '/workspace/api', upstream: UPSTREAM })])
  const store = createStore()
  expect(await secretNamesBoundTo(PRIOR_ID)).toEqual(['API_KEY'])

  moveStrandedHostLocalProjectSecrets(store)

  await expectBindingsPromoted(store)
})

// A portable ID's secret bindings are shared host-wide; one profile's rename must not take them.
it.each([
  ['changes to another GitHub repo', { owner: 'acme', repo: 'web' }, 'github:acme/web'],
  ['is removed', null, PRIOR_ID]
])('leaves github: secret bindings in place when the remote %s', async (_, upstream, nextId) => {
  writeSecretBindingTo(PROMOTED_ID)
  const repo = makeRepo({ id: 'repo-1', path: '/workspace/api', upstream: UPSTREAM })
  writeProfileBoundTo(
    [repo],
    [makeProject({ id: PROMOTED_ID, displayName: 'api', sourceRepoIds: ['repo-1'], config })]
  )
  const store = createStore()

  store.updateRepo(repo, { upstream })

  expect(store.getProjects().map((project) => project.id)).toEqual([nextId])
  expect(await secretNamesBoundTo(PROMOTED_ID)).toEqual(['API_KEY'])
  expect(await secretNamesBoundTo(nextId)).toEqual([])
})

// Builds that promoted the Project without its bindings saved the new ID next to the old binding.
it('repairs bindings left on the repo: ID of an already promoted Project when the profile loads', async () => {
  writeProfileBoundTo(
    [makeRepo({ id: 'repo-1', path: '/workspace/api', upstream: UPSTREAM })],
    [makeProject({ id: PROMOTED_ID, displayName: 'api', sourceRepoIds: ['repo-1'], config })]
  )
  const store = createStore()

  moveStrandedHostLocalProjectSecrets(store)

  await expectBindingsPromoted(store)
})

// A standalone Project survives repo projection, so it is never a predecessor.
it('keeps bindings to a standalone Project whose member repo is promoted', async () => {
  const repo = makeRepo({ id: 'repo-1', path: '/workspace/api' })
  writeProfileBoundTo(
    [repo, makeRepo({ id: 'repo-2', path: '/workspace/web' })],
    [
      priorProject,
      makeProject({ id: 'repo:repo-2', sourceRepoIds: ['repo-2'] }),
      makeProject({
        id: 'proj_team',
        isStandalone: true,
        sourceRepoIds: ['repo-1', 'repo-2'],
        updatedAt: 5
      })
    ],
    [makeTestBot({ id: 'team', folder: 'team', projectId: 'proj_team' })]
  )
  const store = createStore()

  store.updateRepo(repo, { upstream: UPSTREAM })

  expect(store.getBots().map((bot) => [bot.id, bot.projectId])).toEqual([
    ['bound', PROMOTED_ID],
    ['standalone', undefined],
    ['team', 'proj_team']
  ])
  expect(store.getProjects().find((project) => project.id === PROMOTED_ID)?.isStandalone).toBe(
    undefined
  )
})

// Succession claims one predecessor per Project, so a second clone joining it must not strand its bindings.
it('moves bindings of a second clone whose repo joins an existing promoted Project', async () => {
  const clone = makeRepo({ id: 'repo-2', path: '/workspace/api-clone' })
  writeProfileBoundTo(
    [makeRepo({ id: 'repo-1', path: '/workspace/api', upstream: UPSTREAM }), clone],
    [
      makeProject({ id: PROMOTED_ID, displayName: 'api', sourceRepoIds: ['repo-1'] }),
      makeProject({ id: 'repo:repo-2', sourceRepoIds: ['repo-2'] })
    ],
    [makeTestBot({ id: 'clone', folder: 'clone', projectId: 'repo:repo-2' })]
  )
  const store = createStore()
  await store.flushPendingAsync()

  store.updateRepo(clone, { upstream: UPSTREAM })

  expect(store.getProjects().map((project) => project.id)).toEqual([PROMOTED_ID])
  expect(store.getBots().map((bot) => [bot.id, bot.projectId])).toEqual([
    ['bound', PROMOTED_ID],
    ['standalone', undefined],
    ['clone', PROMOTED_ID]
  ])
  await store.flushAsync()
  expect(readPersistedState().bots?.map((bot) => bot.projectId)).toEqual([
    PROMOTED_ID,
    undefined,
    PROMOTED_ID
  ])
})
