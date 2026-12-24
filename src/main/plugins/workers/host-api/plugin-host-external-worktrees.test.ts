import { mkdtempSync, rmSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { holdInFlightWorktreeCreate } from '../../../workspaces/creation/worktree-create-in-flight'
import {
  pendingWorktreeRemovals,
  recordedWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'
import { scanLocalRepoWorktreesForResolution } from '../../../runtime/workspaces/catalog/repo-worktree-resolution-scan'
import { invalidateWorktreeCatalogForRepo } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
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
vi.mock('../../../runtime/workspaces/catalog/repo-worktree-resolution-scan', () => ({
  scanLocalRepoWorktreesForResolution: vi.fn()
}))

afterEach(async () => {
  invalidateWorktreeCatalogForRepo('r1')
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

function fixture(onScan?: () => void) {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-plugin-import-'))
  const store = createStore()
  const repo = makeRepo({
    path: testState.dir,
    externalWorktreeVisibility: 'show',
    externalWorktreeInboxBaselinePaths: ['/wt/seen'],
    importedExternalWorktreePaths: ['/wt/other', '/wt/task']
  })
  store.addRepo(repo)
  const runtime = new OrcaRuntimeService(store)
  const main = {
    path: repo.path,
    head: '',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: true
  }
  const checkout = { ...main, path: '/wt/task', branch: 'refs/heads/task', isMainWorktree: false }
  const git = vi.mocked(scanLocalRepoWorktreesForResolution)
  git.mockImplementation(async () => {
    onScan?.()
    return { ok: true, worktrees: [main, checkout] }
  })
  const services = bindPluginHostServices({
    pluginsDataDir: testState.dir,
    delegate: {
      resolveActiveWorktreeContext: async () => null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false }),
      externalWorktrees: {
        repos: () => store.getRepos(),
        settings: () => store.getSettings(),
        detect: (target, options) =>
          runtime.listDetectedWorktreesForResolvedRepo(target, {
            ...options,
            observationOnly: true
          }),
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
    grantedCapabilities: ['worktree:read', 'worktree:import'],
    params: { projectId: 'r1', worktreeId: 'r1::/wt/task', imported: false }
  }
  return { call, store, repo, git, main }
}

it('keeps hidden checkout data and imports outside existing workspace grants', async () => {
  const { call, store, repo } = fixture()
  store.updateRepo(repo, {
    importedExternalWorktreePaths: ['/wt/other'],
    forgottenWorktreePaths: ['/wt/task']
  })
  const add = { ...call, params: { projectId: 'r1', worktreeId: 'r1::/wt/task', imported: true } }
  const list = { ...call, method: 'workspace.listExternalWorktrees', params: { projectId: 'r1' } }
  const denied = { ok: false, code: 'capability_denied' }
  const legacy = ['workspace:read', 'workspace:write'] as const
  expect(await executePluginHostCall({ ...list, grantedCapabilities: legacy })).toMatchObject(
    denied
  )
  expect(await executePluginHostCall({ ...add, grantedCapabilities: legacy })).toMatchObject(denied)
  expect(
    await executePluginHostCall({ ...list, grantedCapabilities: ['worktree:read'] })
  ).toMatchObject({
    ok: true,
    value: { worktrees: [{ path: '/wt/task', visible: false }] }
  })
  for (const kind of ['worktree:read', 'worktree:import'] as const) {
    expect(
      await executePluginHostCall({ ...add, grantedCapabilities: [...legacy, kind] })
    ).toMatchObject(denied)
  }
  expect(store.getRepo('r1')?.importedExternalWorktreePaths).toEqual(['/wt/other'])
})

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
    externalWorktreeInboxBaselinePaths: ['/wt/seen'],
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

it('refuses a checkout removed outside Orca even when the listing is cached', async () => {
  const { call, store, git, main } = fixture()
  const list = { ...call, method: 'workspace.listExternalWorktrees', params: { projectId: 'r1' } }
  expect(await executePluginHostCall(list)).toMatchObject({
    ok: true,
    value: { worktrees: [{ id: 'r1::/wt/task', idScope: 'path' }] }
  })
  git.mockResolvedValue({ ok: true, worktrees: [main] })
  expect(await executePluginHostCall(call)).toMatchObject({
    ok: false,
    code: 'conflict'
  })
  expect(store.getRepo('r1')?.importedExternalWorktreePaths).toEqual(['/wt/other', '/wt/task'])
})

it('does not write an import when removal starts after discovery', async () => {
  const { call, repo, store } = fixture()
  const source = call.services?.externalWorktrees
  if (!source) {
    throw new Error('missing worktree service')
  }
  const record = {
    repoId: repo.id,
    repoPath: repo.path,
    worktreeId: 'r1::/wt/task',
    worktreePath: '/wt/task',
    branch: 'task',
    head: '',
    deleteBranch: false,
    force: false,
    requestedAt: 1
  }
  const detect = source.detect
  source.detect = async (target, options) => {
    const listing = await detect(target, options)
    recordedWorktreeRemovals.add(record)
    pendingWorktreeRemovals.set(record.worktreeId, record)
    return listing
  }
  try {
    expect(await executePluginHostCall(call)).toMatchObject({ ok: false, code: 'conflict' })
    expect(store.getRepo('r1')?.importedExternalWorktreePaths).toEqual(['/wt/other', '/wt/task'])
  } finally {
    pendingWorktreeRemovals.delete(record.worktreeId)
  }
})

it('rejects a saved instance ID after a checkout is recreated between scans', async () => {
  const { call, store, repo, git, main } = fixture()
  const path = join(repo.path, 'task')
  const createCheckout = async () => {
    await mkdir(path)
    await writeFile(join(path, '.git'), 'gitdir: ../.git/worktrees/task\n')
  }
  await createCheckout()
  const id = `r1::${path}`
  store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), { instanceId: 'original' })
  git.mockResolvedValue({ ok: true, worktrees: [main, { ...main, path, isMainWorktree: false }] })
  const readId = async () => {
    const result = await executePluginHostCall({
      ...call,
      method: 'workspace.listExternalWorktrees',
      params: { projectId: 'r1' }
    })
    if (!result.ok) {
      throw new Error(result.error)
    }
    const { worktrees } = PLUGIN_HOST_API['workspace.listExternalWorktrees'].result.parse(
      result.value
    )
    expect(worktrees).toMatchObject([{ path, idScope: 'instance' }])
    return worktrees[0].id
  }
  const add = (worktreeId: string) =>
    executePluginHostCall({
      ...call,
      params: { projectId: 'r1', worktreeId, imported: true }
    })
  const original = await readId()
  await rename(path, join(repo.path, 'previous'))
  expect(await add(original)).toMatchObject({ ok: false, code: 'conflict' })
  await createCheckout()
  expect(await add(original)).toMatchObject({ ok: false, code: 'conflict' })
  expect(store.getRepo('r1')?.importedExternalWorktreePaths).toEqual(['/wt/other', '/wt/task'])
  expect(await add(await readId())).toMatchObject({ ok: true, value: { changed: true } })
})

it('rejects changes when two Git paths share one saved import key', async () => {
  const { call, store, git, main } = fixture()
  const paths = ['/wt/caf\u00e9', '/wt/cafe\u0301']
  git.mockResolvedValue({
    ok: true,
    worktrees: [main, ...paths.map((path) => ({ ...main, path, isMainWorktree: false }))]
  })
  const list = { ...call, method: 'workspace.listExternalWorktrees', params: { projectId: 'r1' } }
  expect(await executePluginHostCall(list)).toMatchObject({
    ok: true,
    value: { worktrees: paths.map((path) => ({ id: `r1::${path}`, path })) }
  })
  for (const path of paths) {
    const params = { projectId: 'r1', worktreeId: `r1::${path}`, imported: true }
    expect(await executePluginHostCall({ ...call, params })).toMatchObject({
      ok: false,
      code: 'conflict'
    })
  }
  const release = await holdInFlightWorktreeCreate('r1', paths[1])
  try {
    const params = { projectId: 'r1', worktreeId: `r1::${paths[0]}`, imported: true }
    expect(await executePluginHostCall({ ...call, params })).toMatchObject({
      ok: false,
      code: 'conflict'
    })
  } finally {
    release()
  }
  expect(store.getRepo('r1')?.importedExternalWorktreePaths).toEqual(['/wt/other', '/wt/task'])
})

it('keeps an import a worker confirmed while a sidebar refresh was pending', async () => {
  const { call, store, repo } = fixture()
  const before = ['/wt/other']
  store.updateRepo(repo, { importedExternalWorktreePaths: before })
  const after = ['/wt/other', '/wt/task', '/wt/sibling']
  store.updateRepo(repo, {
    externalWorktreeImportId: 'sidebar',
    importedExternalWorktreePathsBase: before,
    importedExternalWorktreePaths: after
  })
  const params = { projectId: 'r1', worktreeId: 'r1::/wt/task', imported: true }
  expect(await executePluginHostCall({ ...call, params })).toEqual({
    ok: true,
    value: { changed: false, imported: true, visible: true }
  })
  store.updateRepo(repo, {
    externalWorktreeImportId: 'sidebar',
    importedExternalWorktreePathsBase: after,
    importedExternalWorktreePaths: before,
    forgottenWorktreePathsRestore: []
  })
  expect(store.getRepo('r1')?.importedExternalWorktreePaths).toEqual(['/wt/other', '/wt/task'])
})

it.each([{ nestWorkspaces: true }, { workspaceDir: '/moved' }])(
  'rejects an import change if the workspace layout changes during discovery (%o)',
  async (change) => {
    const { call, store } = fixture(() => store.updateSettings(change))
    store.updateSettings({ workspaceDir: '/wt', nestWorkspaces: false })
    expect(await executePluginHostCall(call)).toMatchObject({ ok: false, code: 'conflict' })
    expect(store.getRepo('r1')?.importedExternalWorktreePaths).toEqual(['/wt/other', '/wt/task'])
  }
)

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
