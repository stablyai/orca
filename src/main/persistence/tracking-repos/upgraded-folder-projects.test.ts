import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { Repo } from '../../../shared/repository/repo-types'
import { ncaBotProjectWorkspace } from '../../bots/nca-bot-project-workspace'
import { Store } from '../loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../persistence-test-harness'
import {
  mergeProjectHostSetupCompatibilityState,
  prepareLoadedProjectCatalog
} from './project-host-compatibility'

const remote = {
  remoteName: 'origin',
  canonicalKey: 'git.example/company/example',
  remoteUrl: 'https://git.example/company/example.git'
}
function checkout(id: string, addedAt: number): Repo {
  return {
    id,
    addedAt,
    path: `/tmp/${id}`,
    displayName: id,
    kind: 'git',
    badgeColor: '#146c54',
    gitRemoteIdentity: remote
  }
}

it('restores separate project routes for multiple folder imports of one remote after reload', () => {
  const state = getDefaultPersistedState('/tmp')
  const first = checkout('first', 1)
  const second = checkout('second', 2)
  const third = checkout('third', 3)
  delete first.kind
  second.folderUpgradeGitRootPath = second.path
  third.folderUpgradeGitRootPath = third.path
  const repos = [first, second, third]
  const before = mergeProjectHostSetupCompatibilityState(state, repos)
  expect(before.projects).toHaveLength(1)
  Object.assign(state, before)
  const { catalog, changed } = prepareLoadedProjectCatalog(state, repos)
  expect(changed).toBe(true)
  expect(catalog.projects.map((p) => p.sourceRepoIds)).toEqual([['first'], ['second'], ['third']])
  expect(second).toEqual({
    ...checkout('second', 2),
    folderUpgradeGitRootPath: second.path,
    linkedFolderProjectId: 'repo:second'
  })
  const store = {
    getProjects: () => catalog.projects,
    getProjectHostSetups: () => catalog.projectHostSetups,
    getRepo: (id: string) => repos.find((r) => r.id === id)
  }
  expect(ncaBotProjectWorkspace({ projectId: before.projects[0].id }, store)).toBe(
    'id:first::/tmp/first'
  )
  expect(ncaBotProjectWorkspace({ projectId: 'repo:second' }, store)).toBe('id:second::/tmp/second')
  expect(ncaBotProjectWorkspace({ projectId: 'repo:third' }, store)).toBe('id:third::/tmp/third')
  expect(prepareLoadedProjectCatalog({ ...state, ...catalog }, repos).changed).toBe(false)
})

it('leaves deliberate Git imports and custom project membership alone', () => {
  const state = getDefaultPersistedState('/tmp')
  const repos = [checkout('first', 1), checkout('second', 2)]
  Object.assign(state, mergeProjectHostSetupCompatibilityState(state, repos))
  expect(prepareLoadedProjectCatalog(state, repos).changed).toBe(false)
  repos[1].folderUpgradeGitRootPath = repos[1].path
  state.projects[0].members = [
    { id: 'member', kind: 'git', repoId: 'second', displayName: 'second' }
  ]
  expect(prepareLoadedProjectCatalog(state, repos).catalog.projects).toHaveLength(1)
  expect(repos[1].linkedFolderProjectId).toBeUndefined()
})

it('does not take over another host’s folder identity or move a project between different remotes', () => {
  const state = getDefaultPersistedState('/tmp')
  const first = checkout('first', 1)
  const second = checkout('second', 2)
  second.folderUpgradeGitRootPath = second.path
  const repos = [first, second]
  Object.assign(state, mergeProjectHostSetupCompatibilityState(state, repos))
  const local = state.projectHostSetups.find((s) => s.repoId === second.id)
  if (!local) {
    throw new Error('Missing test setup')
  }
  const other = { ...local, hostId: 'ssh:other' as const, projectId: 'repo:second' }
  const foreign = { ...state, projectHostSetups: [...state.projectHostSetups, other] }
  prepareLoadedProjectCatalog(foreign, repos)
  expect(second.linkedFolderProjectId).toBeUndefined()
  first.upstream = { owner: 'org', repo: 'example' }
  second.upstream = first.upstream
  second.gitRemoteIdentity = {
    ...remote,
    canonicalKey: 'git.example/fork/example',
    remoteUrl: 'https://git.example/fork/example.git'
  }
  Object.assign(state, mergeProjectHostSetupCompatibilityState(state, repos))
  prepareLoadedProjectCatalog(state, repos)
  expect(second.linkedFolderProjectId).toBeUndefined()
})

it('keeps a newly discovered folder separate after late remote metadata and a SQLite reload', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-split-'))
  try {
    const dataFile = join(root, 'profile', 'data.json')
    const store = createSqliteTestStore(Store, { dataFile })
    const first = checkout('first', 1)
    const second = {
      ...checkout('second', 2),
      kind: 'folder' as const,
      gitRemoteIdentity: undefined
    }
    store.addRepo(first)
    store.addRepo(second)
    store.updateRepo(second, { kind: 'git', folderUpgradeGitRootPath: second.path })
    store.updateRepo(second, { gitRemoteIdentity: remote })
    expect(store.getRepo('second')?.linkedFolderProjectId).toBe('repo:second')
    await store.flushPendingOrThrowAsync()
    await closeTestStores()
    const after = createSqliteTestStore(Store, { dataFile })
    expect(after.getRepo('second')).toMatchObject({
      id: 'second',
      kind: 'git',
      path: second.path,
      linkedFolderProjectId: 'repo:second'
    })
    expect(after.getProjectHostSetups().find((s) => s.repoId === 'second')).toMatchObject({
      projectId: 'repo:second',
      kind: 'git',
      path: second.path
    })
  } finally {
    await closeTestStores()
    await rm(root, { recursive: true, force: true })
  }
})
