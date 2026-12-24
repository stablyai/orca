import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { mergeWorktree } from '../../../ipc/worktrees/metadata/worktree-metadata-merge'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { pluginHostCallRevoked } from './plugin-host-call-scope'
import { executePluginHostCall, type ExecutePluginHostCallInput } from './plugin-host-methods'
import { bindPluginHostServices } from './plugin-host-service-bindings'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

function fixture(onScan?: () => void) {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-plugin-import-'))
  const store = createStore()
  const repo = makeRepo({
    externalWorktreeVisibility: 'show',
    importedExternalWorktreePaths: ['/wt/other', '/wt/task']
  })
  store.addRepo(repo)
  const runtime = new OrcaRuntimeService(store)
  const checkout = mergeWorktree(
    'r1',
    {
      path: '/wt/task',
      head: '',
      branch: 'refs/heads/task',
      isBare: false,
      isMainWorktree: false
    },
    undefined
  )
  const services = bindPluginHostServices({
    pluginsDataDir: testState.dir,
    delegate: {
      resolveActiveWorktreeContext: async () => null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false }),
      externalWorktrees: {
        repos: () => store.getRepos(),
        defaults: () => undefined,
        detect: async () => {
          onScan?.()
          return {
            authoritative: true,
            repoKind: 'git',
            repoId: 'r1',
            source: 'git',
            worktrees: [
              { ...checkout, selectedCheckout: false, ownership: 'external', visible: true }
            ]
          }
        },
        setImported: (target, path, imported) =>
          runtime.setExternalWorktreeImported(target, path, imported)
      }
    }
  })
  const call: ExecutePluginHostCallInput = {
    pluginId: 'test.imports',
    surface: 'worker',
    services,
    audit: { record: async () => {} },
    method: 'workspace.setExternalWorktreeImported',
    grantedCapabilities: ['workspace:read', 'workspace:write'],
    params: { projectId: 'r1', worktreeId: 'r1::/wt/task', imported: false }
  }
  return { call, store, repo }
}

it('hides a previously forgotten checkout again on undo even when its source is shown', async () => {
  const { call, store, repo } = fixture()
  store.updateRepo(repo, {
    importedExternalWorktreePaths: ['/wt/other'],
    forgottenWorktreePaths: ['/wt/task']
  })
  const list = { ...call, method: 'workspace.listExternalWorktrees', params: { projectId: 'r1' } }
  const add = { projectId: 'r1', worktreeId: 'r1::/wt/task', imported: true }
  expect(await executePluginHostCall({ ...call, params: add })).toEqual({
    ok: true,
    value: { changed: true, imported: true, visible: true }
  })
  expect(await executePluginHostCall(list)).toMatchObject({
    ok: true,
    value: { worktrees: [{ imported: true, visible: true, visibleWithoutImport: false }] }
  })
  expect(await executePluginHostCall(call)).toEqual({
    ok: true,
    value: { changed: true, imported: false, visible: false }
  })
  expect(store.getRepo('r1')).toMatchObject({
    importedExternalWorktreePaths: ['/wt/other'],
    forgottenWorktreePaths: ['/wt/task']
  })
})

it('drops only the explicit import and reports a source-visible checkout even on retry', async () => {
  const { call, store } = fixture()
  expect(await executePluginHostCall(call)).toEqual({
    ok: true,
    value: { changed: true, imported: false, visible: true }
  })
  expect(await executePluginHostCall(call)).toEqual({
    ok: true,
    value: { changed: false, imported: false, visible: true }
  })
  expect(store.getRepo('r1')?.importedExternalWorktreePaths).toEqual(['/wt/other'])
})

it('refuses an import entry that is no longer a detected checkout', async () => {
  const { call, store } = fixture()
  const stale = { projectId: 'r1', worktreeId: 'r1::/wt/other', imported: false }
  expect(await executePluginHostCall({ ...call, params: stale })).toMatchObject({
    ok: false,
    code: 'conflict'
  })
  expect(store.getRepo('r1')?.importedExternalWorktreePaths).toEqual(['/wt/other', '/wt/task'])
})

it('refuses a write that lost approval during detection', async () => {
  let active = true
  const { call, store } = fixture(() => {
    active = false
  })
  const scope = {
    assertActive() {
      if (!active) {
        throw pluginHostCallRevoked()
      }
    }
  }
  expect(await executePluginHostCall({ ...call, scope })).toMatchObject({
    ok: false,
    code: 'consent_required'
  })
  expect(store.getRepo('r1')?.importedExternalWorktreePaths).toEqual(['/wt/other', '/wt/task'])
})
