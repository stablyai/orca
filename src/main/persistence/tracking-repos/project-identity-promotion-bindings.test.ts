import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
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
import type { Repo } from '../../../shared/repository/repo-types'
import type { Project } from '../../../shared/project/project-types'
import type { Bot } from '../../../shared/bot-types'
import type { Store } from '../loading-store/store'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const PRIOR_ID = 'repo:repo-1'
const PROMOTED_ID = 'github:acme/api'
const UPSTREAM = { owner: 'acme', repo: 'api' }

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-project-promotion-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

const priorProject = makeProject({ id: PRIOR_ID, displayName: 'api', sourceRepoIds: ['repo-1'] })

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
      makeTestBot({ id: 'bound', projectId: PRIOR_ID }),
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

  store.updateRepo(repo, { upstream: UPSTREAM })

  expect(written[0]).toEqual(expect.arrayContaining(['projects', 'bots', 'folderWorkspaces']))
  await expectBindingsPromoted(store)
})

it('moves Project bindings when a profile loads with a promoted repo', async () => {
  writeProfileBoundTo([makeRepo({ id: 'repo-1', path: '/workspace/api', upstream: UPSTREAM })])

  await expectBindingsPromoted(createStore())
})

// Builds that promoted the Project without its bindings saved the new ID next to the old binding.
it('repairs bindings left on the repo: ID of an already promoted Project when the profile loads', async () => {
  writeProfileBoundTo(
    [makeRepo({ id: 'repo-1', path: '/workspace/api', upstream: UPSTREAM })],
    [makeProject({ id: PROMOTED_ID, displayName: 'api', sourceRepoIds: ['repo-1'] })]
  )

  await expectBindingsPromoted(createStore())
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
