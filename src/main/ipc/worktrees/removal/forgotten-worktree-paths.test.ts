// A checkout removed from Orca stays hidden while git lists it, until an import or an Orca re-create.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import { rememberForgottenWorktreePaths } from './forgotten-worktree-paths'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-forgotten-worktree-paths-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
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
