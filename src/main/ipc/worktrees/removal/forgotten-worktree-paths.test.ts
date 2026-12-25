// A checkout removed from Orca stays hidden while git lists it, until an import or an Orca re-create.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import {
  releaseForgottenWorktreePaths,
  rememberForgottenWorktreePaths
} from './forgotten-worktree-paths'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-forgotten-worktree-paths-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

const member: TaskFolderMemberCheckout = {
  memberId: 'm1',
  displayName: 'api',
  kind: 'git',
  sourcePath: '/api',
  checkoutPath: '/tasks/t1/api',
  relativePath: 'api',
  repoId: 'r2'
}

it('drops an earlier import of a forgotten checkout, matched however its path is spelled', () => {
  const store = createStore()
  const repo = makeRepo({ importedExternalWorktreePaths: ['/wt/a', '/wt/b'] })
  store.addRepo(repo)
  rememberForgottenWorktreePaths(store, repo, '/wt/a/', undefined)
  expect(store.getRepo('r1')).toMatchObject({
    importedExternalWorktreePaths: ['/wt/b'],
    forgottenWorktreePaths: ['/wt/a/']
  })
})

it('brings a forgotten checkout back when the user imports it', () => {
  const store = createStore()
  const repo = makeRepo({ forgottenWorktreePaths: ['/wt/a', '/wt/b'] })
  store.addRepo(repo)
  store.updateRepo(repo, { importedExternalWorktreePaths: ['/wt/a/'] })
  expect(store.getRepo('r1')?.forgottenWorktreePaths).toEqual(['/wt/b'])
})

it('brings a forgotten checkout and its Task Folder member back when Orca creates them again', () => {
  const store = createStore()
  const repo = makeRepo({ forgottenWorktreePaths: ['/tasks/t1/web', '/wt/b'] })
  store.addRepo(repo)
  store.addRepo(makeRepo({ id: 'r2', path: '/api', forgottenWorktreePaths: ['/tasks/t1/api'] }))
  releaseForgottenWorktreePaths(store, repo, '/tasks/t1/web', [member])
  expect(store.getRepo('r1')?.forgottenWorktreePaths).toEqual(['/wt/b'])
  expect(store.getRepo('r2')?.forgottenWorktreePaths).toEqual([])
})

it('keeps every path of three forgets issued together in one repo', () => {
  const store = createStore()
  store.addRepo(makeRepo())
  // Each forget read the repo row before awaiting its teardown, so all three hold the same copy.
  const readBeforeTeardown = { ...store.getRepo('r1')! }
  for (const path of ['/wt/a', '/wt/b', '/wt/c']) {
    rememberForgottenWorktreePaths(store, readBeforeTeardown, path, undefined)
  }
  expect(store.getRepo('r1')?.forgottenWorktreePaths).toEqual(['/wt/a', '/wt/b', '/wt/c'])
})

it('keeps both of two imported checkouts forgotten in turn', () => {
  const store = createStore()
  store.addRepo(makeRepo({ importedExternalWorktreePaths: ['/wt/a', '/wt/b'] }))
  rememberForgottenWorktreePaths(store, store.getRepo('r1')!, '/wt/a', undefined)
  rememberForgottenWorktreePaths(store, store.getRepo('r1')!, '/wt/b', undefined)
  expect(store.getRepo('r1')?.forgottenWorktreePaths).toEqual(['/wt/a', '/wt/b'])
})

it('keeps an earlier forgotten path when a repo with other imports forgets another', () => {
  const store = createStore()
  store.addRepo(
    makeRepo({ importedExternalWorktreePaths: ['/wt/z'], forgottenWorktreePaths: ['/wt/x'] })
  )
  rememberForgottenWorktreePaths(store, store.getRepo('r1')!, '/wt/a', undefined)
  expect(store.getRepo('r1')?.forgottenWorktreePaths).toEqual(['/wt/x', '/wt/a'])
})

it('keeps a checkout forgotten when a client imports another from a copy read before the forget', () => {
  const store = createStore()
  store.addRepo(makeRepo({ importedExternalWorktreePaths: ['/wt/a', '/wt/d'] }))
  rememberForgottenWorktreePaths(store, store.getRepo('r1')!, '/wt/a', undefined)
  store.updateRepo(store.getRepo('r1')!, {
    importedExternalWorktreePaths: ['/wt/a', '/wt/d', '/wt/c'],
    importedExternalWorktreePathsBase: ['/wt/a', '/wt/d']
  })
  const repo = store.getRepo('r1')
  expect(repo?.importedExternalWorktreePaths).toEqual(['/wt/d', '/wt/c'])
  expect(repo?.forgottenWorktreePaths).toEqual(['/wt/a'])
  expect(repo).not.toHaveProperty('importedExternalWorktreePathsBase')
})

it('forgets repeated member paths on the local registration and releases only the recreated path', () => {
  const store = createStore()
  const repo = makeRepo()
  store.addRepo(repo)
  store.addRepo(
    makeRepo({ id: 'r2', path: '/remote', executionHostId: 'ssh:remote', connectionId: 'remote' })
  )
  store.addRepo(
    makeRepo({
      id: 'r2',
      path: '/api',
      importedExternalWorktreePaths: [member.checkoutPath, '/keep']
    })
  )
  const other = { ...member, checkoutPath: '/tasks/t1/other' }
  rememberForgottenWorktreePaths(store, repo, '/tasks/t1/web', [member, other])
  expect(store.getRepoForHost('r2', 'local')).toMatchObject({
    forgottenWorktreePaths: ['/tasks/t1/api', '/tasks/t1/other'],
    importedExternalWorktreePaths: ['/keep']
  })
  releaseForgottenWorktreePaths(store, repo, '/tasks/t1/web', [
    { ...member, checkoutPath: '/tasks/t1/api/' }
  ])
  expect(store.getRepoForHost('r2', 'local')?.forgottenWorktreePaths).toEqual(['/tasks/t1/other'])
  expect(store.getRepoForHost('r2', 'ssh:remote')?.forgottenWorktreePaths).toBeUndefined()
})
