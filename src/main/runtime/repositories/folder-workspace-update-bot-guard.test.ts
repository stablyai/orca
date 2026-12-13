import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { newBotRecord } from '../../bots/bot-new-record'
import * as pathStatus from '../../project-groups/folder-workspace-path-status'
import { RuntimeProjectGroupController } from './runtime-project-group-controller'

vi.mock('../../project-groups/folder-workspace-path-status', async (importOriginal) => {
  const actual = await importOriginal<typeof pathStatus>()
  return {
    ...actual,
    getFolderWorkspacePathStatusForPath: vi.fn(actual.getFolderWorkspacePathStatusForPath)
  }
})

afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

function fixture() {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-update-bot-home-'))
  const store = createStore()
  const original = join(testState.dir, 'before')
  const moved = join(testState.dir, 'after')
  const foreign = join(testState.dir, 'foreign')
  for (const path of [original, moved, foreign]) {
    mkdirSync(path)
  }
  const group = store.createProjectGroup({
    name: 'Bots',
    parentPath: testState.dir,
    createdFrom: 'manual'
  })
  const workspace = store.createFolderWorkspace({
    projectGroupId: group.id,
    name: 'Home',
    folderPath: original
  })
  const bot = {
    ...newBotRecord({ name: 'Guarded' }, 1),
    paused: true,
    folder: 'before',
    folderWorkspaceId: workspace.id
  }
  const controller = new RuntimeProjectGroupController({
    getStore: () => store,
    resolveRepo: vi.fn(),
    notifyReposChanged: vi.fn(),
    resolveFolderConnectionId: () => null,
    teardownFolderWorkspacePtys: async () => {},
    acquireFileWatcherRemoval: async () => ({ finish: async () => {} }),
    cleanupRemovedFolderWorkspaceState: () => {},
    emitWorktreeLifecycle: () => {}
  })
  return { store, workspace, bot, controller, original, moved, foreign }
}

it('rechecks bot ownership and current path after asynchronous path validation', async () => {
  const f = fixture()
  vi.mocked(pathStatus.getFolderWorkspacePathStatusForPath).mockImplementationOnce(async () => {
    f.store.saveBot({ ...f.bot, folder: 'after' })
    f.store.updateFolderWorkspace(f.workspace.id, { folderPath: f.moved })
    return { path: f.foreign, exists: true }
  })
  await expect(
    f.controller.updateFolderWorkspace(f.workspace.id, { folderPath: f.foreign })
  ).rejects.toThrow('Move bot home')
  expect(f.store.getFolderWorkspaces().find((row) => row.id === f.workspace.id)?.folderPath).toBe(
    f.moved
  )
})

it('allows bot metadata and its existing path while keeping unrelated path changes available', async () => {
  const f = fixture()
  f.store.saveBot(f.bot)
  await expect(
    f.controller.updateFolderWorkspace(f.workspace.id, { name: 'Renamed' })
  ).resolves.toMatchObject({ name: 'Renamed' })
  await expect(
    f.controller.updateFolderWorkspace(f.workspace.id, { folderPath: f.original })
  ).resolves.toMatchObject({ folderPath: f.original })
  const other = f.store.createFolderWorkspace({
    projectGroupId: f.workspace.projectGroupId,
    name: 'Other',
    folderPath: f.original
  })
  await expect(
    f.controller.updateFolderWorkspace(other.id, { folderPath: f.foreign })
  ).resolves.toMatchObject({ folderPath: f.foreign })
})
