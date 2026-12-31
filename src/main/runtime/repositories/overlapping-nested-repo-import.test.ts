import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import type { Store } from '../../persistence/loading-store/store'
import { RuntimeNestedRepoImport } from './runtime-nested-repo-import'

let folder: string
let store: Store
let nestedImport: RuntimeNestedRepoImport

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-nested-import-profile-'))
  installFakeAppEnvironment({ getPath: () => testState.dir })
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'orca-nested-import-')))
  for (const name of ['api', 'web']) {
    execFileSync('git', ['init', '-q', join(folder, name)])
  }
  store = createStore()
  nestedImport = new RuntimeNestedRepoImport({
    getStore: () => store,
    invalidateResolvedWorktrees: () => {},
    invalidateWorktreeScan: () => {},
    notifyReposChanged: () => {},
    enqueueRepositoryMetadata: () => {}
  })
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
  rmSync(folder, { recursive: true, force: true })
})

const importRepos = (...names: string[]) =>
  nestedImport.import({
    parentPath: folder,
    groupName: 'shop',
    projectPaths: names.map((name) => join(folder, name)),
    mode: 'group'
  })

it('gives a retry the result of the import that is still running', async () => {
  const [first, retry] = await Promise.all([importRepos('api', 'web'), importRepos('api', 'web')])

  expect([first.importedCount, first.alreadyKnownCount]).toEqual([2, 0])
  expect(retry).toEqual(first)
  expect(store.getProjectGroups()).toHaveLength(1)
})

it('puts two overlapping selections from one folder into one group', async () => {
  const [api, web] = await Promise.all([importRepos('api'), importRepos('web')])

  expect([api.importedCount, web.importedCount]).toEqual([1, 1])
  expect(store.getProjectGroups()).toHaveLength(1)
  expect(web.group?.id).toBe(api.group?.id)
})
