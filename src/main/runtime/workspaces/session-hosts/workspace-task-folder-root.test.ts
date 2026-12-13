import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState,
  writeDataFile
} from '../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../orca-runtime'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const taskFolder = 'repo::/projects/root::workspace:4f6c2a1e-8d3b-4c5a-9e7f-1b2c3d4e5f60'
const repo = makeRepo({ id: 'repo', path: '/projects/root', kind: 'folder' })

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-task-folder-root-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

it("never lets another host's read claim an unstamped legacy row", () => {
  writeDataFile({
    ...getDefaultPersistedState(testState.dir),
    repos: [repo],
    worktreeMeta: { [taskFolder]: { taskFolderRoot: '/workspaces/job' } }
  })
  const store = createStore()
  const runtime = new OrcaRuntimeService(store)

  expect(runtime.getWorkspaceTaskFolderRoot(taskFolder, 'runtime:paired-server')).toBeUndefined()
  expect(store.getWorktreeMeta(taskFolder)?.hostId).toBeUndefined()
  expect(runtime.getWorkspaceTaskFolderRoot(taskFolder, 'local')).toBe('/workspaces/job')
  expect(runtime.getWorkspaceTaskFolderRoot(taskFolder)).toBe('/workspaces/job')
})

it('reads each host its own metadata when the repo is registered on two hosts', () => {
  const store = createStore()
  store.addRepo(repo)
  store.addRepo({ ...repo, connectionId: 'build-box' })
  store.setWorktreeMeta(hostWorktreeTarget({ id: taskFolder, hostId: 'local' }), {
    taskFolderRoot: '/workspaces/job'
  })
  store.setWorktreeMeta(hostWorktreeTarget({ id: taskFolder, hostId: 'ssh:build-box' }), {
    taskFolderRoot: '/remote/job'
  })
  const runtime = new OrcaRuntimeService(store)

  expect(runtime.getWorkspaceTaskFolderRoot(taskFolder, 'local')).toBe('/workspaces/job')
  expect(runtime.getWorkspaceTaskFolderRoot(taskFolder, 'ssh:build-box')).toBe('/remote/job')
  expect(runtime.getWorkspaceTaskFolderRoot(taskFolder, 'runtime:paired-server')).toBeUndefined()
})
