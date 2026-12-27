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
    legacyStart: () =>
      store.updateRepo(repo, {
        ...add,
        externalWorktreeInboxBaselinePaths: ['/wt/seen', '/wt/task']
      }),
    legacyFail: () =>
      store.updateRepo(repo, {
        ...remove,
        externalWorktreeInboxBaselinePaths: ['/wt/seen'],
        forgottenWorktreePathsRestore: forgottenWorktreePaths
      }),
    remove: () => store.updateRepo(repo, remove),
    acknowledgeOther: () =>
      store.updateRepo(repo, {
        externalWorktreeInboxBaselinePaths: ['/wt/seen', '/wt/task', '/wt/other']
      }),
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

it.each(['confirm', 'fail'])('keeps a concurrent import when the first response is %s', (first) => {
  const inbox = inboxFixture()
  inbox.start('first')
  inbox.start('second')
  if (first === 'confirm') {
    inbox.confirm('second')
    inbox.fail('first')
  } else {
    inbox.fail('first')
    inbox.confirm('second')
  }
  expect(inbox.read()).toMatchObject({
    importedExternalWorktreePaths: ['/wt/task'],
    forgottenWorktreePaths: [],
    externalWorktreeInboxBaselinePaths: ['/wt/seen', '/wt/task']
  })
})

it('rolls back an overlapping import only after the last batch fails', () => {
  const inbox = inboxFixture()
  inbox.start('first')
  inbox.start('second')
  inbox.fail('first')
  expect(inbox.read()?.importedExternalWorktreePaths).toEqual(['/wt/task'])
  inbox.fail('second')
  expect(inbox.read()).toMatchObject(original)
})

it.each(['legacy', 'current'])(
  'keeps the successful sidebar import when the %s client rolls back',
  (failed) => {
    const inbox = inboxFixture()
    if (failed === 'legacy') {
      inbox.legacyStart()
      inbox.start('current')
      inbox.confirm('current')
      inbox.legacyFail()
    } else {
      inbox.start('current')
      inbox.legacyStart()
      inbox.fail('current')
    }
    expect(inbox.read()).toMatchObject({
      importedExternalWorktreePaths: ['/wt/task'],
      forgottenWorktreePaths: [],
      externalWorktreeInboxBaselinePaths: ['/wt/seen', '/wt/task']
    })
    inbox.remove()
    expect(inbox.read()?.importedExternalWorktreePaths).toEqual([])
    inbox.start('again')
    inbox.fail('again')
    expect(inbox.read()).toMatchObject({
      importedExternalWorktreePaths: [],
      forgottenWorktreePaths: [],
      externalWorktreeInboxBaselinePaths: ['/wt/seen', '/wt/task']
    })
  }
)

it.each([
  ['legacy', false],
  ['current', false],
  ['legacy', true],
  ['current', true]
])(
  'restores the initial state when %s rolls back first (intervening plugin removal: %s)',
  (first, removed) => {
    const inbox = inboxFixture()
    inbox.legacyStart()
    if (removed) {
      inbox.plugin(false)
    }
    inbox.start('current')
    if (first === 'legacy') {
      inbox.legacyFail()
      expect(inbox.read()?.importedExternalWorktreePaths).toEqual(['/wt/task'])
      inbox.fail('current')
    } else {
      inbox.fail('current')
      expect(inbox.read()?.importedExternalWorktreePaths).toEqual(removed ? [] : ['/wt/task'])
      inbox.legacyFail()
    }
    expect(inbox.read()).toMatchObject(original)
  }
)

it('protects a worker confirmation from a legacy rollback but allows a later removal', () => {
  const inbox = inboxFixture()
  inbox.legacyStart()
  inbox.plugin(true)
  inbox.legacyFail()
  expect(inbox.read()).toMatchObject({
    ...original,
    importedExternalWorktreePaths: ['/wt/task']
  })
  inbox.remove()
  expect(inbox.read()).toMatchObject(original)
  inbox.legacyStart()
  inbox.legacyFail()
  expect(inbox.read()).toMatchObject(original)
})

it('keeps an import made before a stale legacy request reaches the owner', () => {
  const inbox = inboxFixture()
  inbox.plugin(true)
  inbox.legacyStart()
  inbox.legacyFail()
  expect(inbox.read()).toMatchObject({
    ...original,
    importedExternalWorktreePaths: ['/wt/task']
  })
  inbox.plugin(false)
  expect(inbox.read()).toMatchObject(original)
})

it('keeps a worker claim and unrelated discovery changes until the next forget', () => {
  const inbox = inboxFixture([])
  inbox.legacyStart()
  inbox.plugin(true)
  inbox.acknowledgeOther()
  inbox.legacyFail()
  expect(inbox.read()).toMatchObject({
    importedExternalWorktreePaths: ['/wt/task'],
    externalWorktreeInboxBaselinePaths: ['/wt/seen', '/wt/other']
  })
  inbox.forget()
  inbox.legacyStart()
  inbox.legacyFail()
  expect(inbox.read()?.importedExternalWorktreePaths).toEqual([])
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

it.each([false, true])(
  'protects overlapping legacy imports (prior worker import: %s)',
  (worker) => {
    const inbox = inboxFixture()
    if (worker) {
      inbox.plugin(true)
    }
    inbox.legacyStart()
    inbox.legacyStart()
    inbox.legacyFail()
    expect(inbox.read()).toMatchObject({
      importedExternalWorktreePaths: ['/wt/task'],
      forgottenWorktreePaths: worker ? ['/wt/task'] : [],
      externalWorktreeInboxBaselinePaths: ['/wt/seen', '/wt/task']
    })
    inbox.legacyFail()
    expect(inbox.read()).toMatchObject({
      ...original,
      importedExternalWorktreePaths: worker ? ['/wt/task'] : []
    })
  }
)

it('does not carry a successful legacy claim over an explicit removal', () => {
  const inbox = inboxFixture()
  inbox.legacyStart()
  inbox.plugin(false)
  inbox.legacyStart()
  inbox.legacyFail()
  expect(inbox.read()).toMatchObject({
    importedExternalWorktreePaths: [],
    forgottenWorktreePaths: [],
    externalWorktreeInboxBaselinePaths: ['/wt/seen', '/wt/task']
  })
})
