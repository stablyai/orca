import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { closeTestStores, createStore, makeRepo, testState } from '../persistence-test-harness'

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

it.each(['group deletion', 'plugin removal'])(
  'restores hidden and discovery state when an inbox import fails after %s',
  (change) => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-inbox-rollback-'))
    const store = createStore()
    const group = store.createProjectGroup({ name: 'Group', createdFrom: 'manual' })
    const repo = makeRepo({
      projectGroupId: group.id,
      externalWorktreeVisibility: 'show',
      externalWorktreeInboxBaselinePaths: ['/wt/seen'],
      forgottenWorktreePaths: ['/wt/task']
    })
    store.addRepo(repo)
    const batch = { externalWorktreeImportId: 'batch' }
    const remove = {
      importedExternalWorktreePathsBase: ['/wt/task'],
      importedExternalWorktreePaths: []
    }
    expect(
      store.updateRepo(repo, {
        ...batch,
        importedExternalWorktreePathsBase: [],
        importedExternalWorktreePaths: ['/wt/task']
      })
    ).toMatchObject({
      importedExternalWorktreePaths: ['/wt/task'],
      forgottenWorktreePaths: [],
      externalWorktreeInboxBaselinePaths: ['/wt/seen', '/wt/task']
    })
    if (change === 'group deletion') {
      expect(store.deleteProjectGroup(group.id)).toBe(true)
      expect(store.getRepo(repo.id)?.projectGroupId).toBeNull()
    } else {
      expect(
        store.updateRepo(repo, { ...remove, preserveForgottenWorktreePaths: true })
      ).toMatchObject({ importedExternalWorktreePaths: [] })
    }
    store.updateRepo(repo, { ...batch, ...remove, forgottenWorktreePathsRestore: ['/wt/task'] })
    expect(store.getRepo(repo.id)).toMatchObject({
      importedExternalWorktreePaths: [],
      forgottenWorktreePaths: ['/wt/task'],
      externalWorktreeInboxBaselinePaths: ['/wt/seen']
    })
  }
)
