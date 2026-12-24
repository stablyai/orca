import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { closeTestStores, createStore, makeRepo, testState } from '../persistence-test-harness'

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

function inboxFixture(forgottenWorktreePaths = ['/wt/task']) {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-inbox-rollback-'))
  const store = createStore()
  const group = store.createProjectGroup({ name: 'Group', createdFrom: 'manual' })
  const repo = makeRepo({
    projectGroupId: group.id,
    externalWorktreeVisibility: 'show',
    externalWorktreeInboxBaselinePaths: ['/wt/seen'],
    forgottenWorktreePaths
  })
  store.addRepo(repo)
  const add = { importedExternalWorktreePathsBase: [], importedExternalWorktreePaths: ['/wt/task'] }
  const remove = {
    importedExternalWorktreePathsBase: ['/wt/task'],
    importedExternalWorktreePaths: []
  }
  return {
    forget: () => store.updateLocalForgottenPaths(new Map([[repo.id, ['/wt/task']]]), 'forget'),
    start: (id: string) => store.updateRepo(repo, { ...add, externalWorktreeImportId: id }),
    confirm: (id: string) => store.updateRepo(repo, { externalWorktreeImportId: id }),
    fail: (id: string) =>
      store.updateRepo(repo, {
        ...remove,
        externalWorktreeImportId: id,
        forgottenWorktreePathsRestore: []
      }),
    plugin: (imported: boolean) =>
      store.updateRepo(repo, {
        ...(imported ? add : remove),
        preserveForgottenWorktreePaths: true
      }),
    ungroup: () => store.deleteProjectGroup(group.id),
    read: () => store.getRepo(repo.id)
  }
}

const original = {
  importedExternalWorktreePaths: [],
  forgottenWorktreePaths: ['/wt/task'],
  externalWorktreeInboxBaselinePaths: ['/wt/seen']
}

it.each(['group deletion', 'plugin removal'])(
  'restores hidden and discovery state when an inbox import fails after %s',
  (change) => {
    const inbox = inboxFixture()
    expect(inbox.start('first')).toMatchObject({
      importedExternalWorktreePaths: ['/wt/task'],
      forgottenWorktreePaths: [],
      externalWorktreeInboxBaselinePaths: ['/wt/seen', '/wt/task']
    })
    if (change === 'group deletion') {
      expect(inbox.ungroup()).toBe(true)
      expect(inbox.read()?.projectGroupId).toBeNull()
    } else {
      expect(inbox.plugin(false)).toMatchObject({ importedExternalWorktreePaths: [] })
    }
    inbox.fail('first')
    expect(inbox.read()).toMatchObject(original)
  }
)

it.each([
  ['first', 'second'],
  ['second', 'first']
])(
  'restores the original checkout state when the %s import fails before the %s',
  (earlier, later) => {
    const inbox = inboxFixture()
    inbox.start('first')
    inbox.plugin(false)
    inbox.start('second')
    inbox.fail(earlier)
    expect(inbox.read()?.importedExternalWorktreePaths).toEqual(
      earlier === 'first' ? ['/wt/task'] : []
    )
    inbox.fail(later)
    expect(inbox.read()).toMatchObject(original)
  }
)

it('keeps a worker-confirmed import but rolls back the failed sidebar changes', () => {
  const inbox = inboxFixture()
  inbox.start('first')
  inbox.plugin(true)
  inbox.fail('first')
  expect(inbox.read()).toMatchObject({
    ...original,
    importedExternalWorktreePaths: ['/wt/task']
  })
  inbox.plugin(false)
  expect(inbox.read()).toMatchObject(original)
})

it('undoes only the discovery acknowledgment when a worker imported the path first', () => {
  const inbox = inboxFixture([])
  inbox.plugin(true)
  inbox.start('sidebar')
  inbox.fail('sidebar')
  expect(inbox.read()).toMatchObject({
    importedExternalWorktreePaths: ['/wt/task'],
    externalWorktreeInboxBaselinePaths: ['/wt/seen']
  })
})

it.each(['first', 'second'])(
  'preserves a later forget when the %s batch fails first',
  (earlier) => {
    const inbox = inboxFixture([])
    inbox.start('first')
    inbox.forget()
    inbox.start('second')
    inbox.fail(earlier)
    inbox.fail(earlier === 'first' ? 'second' : 'first')
    expect(inbox.read()).toMatchObject(original)
  }
)

it('does not let a delayed success release a newer forget', () => {
  const inbox = inboxFixture([])
  inbox.start('first')
  inbox.forget()
  inbox.start('second')
  inbox.confirm('first')
  inbox.fail('second')
  expect(inbox.read()).toMatchObject({
    ...original,
    externalWorktreeInboxBaselinePaths: ['/wt/seen', '/wt/task']
  })
})

it.each(['first', 'second'])('keeps the successful %s batch when the other fails', (successful) => {
  const inbox = inboxFixture()
  inbox.start('first')
  inbox.plugin(false)
  inbox.start('second')
  inbox.confirm(successful)
  inbox.fail(successful === 'first' ? 'second' : 'first')
  expect(inbox.read()).toMatchObject({
    importedExternalWorktreePaths: successful === 'first' ? [] : ['/wt/task'],
    forgottenWorktreePaths: [],
    externalWorktreeInboxBaselinePaths: ['/wt/seen', '/wt/task']
  })
})
