import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  listEphemeralVmRuntimes,
  upsertEphemeralVmRuntime
} from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import { findWorkspaceEphemeralVmRuntime } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-workspace-runtime'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { ShellRecipeDriver } from '../../environment-providers/shell-recipe-driver'
import type { Store } from '../../persistence/loading-store/store'
import { desktopWorkspaceSleepPlatform } from '../../runtime/construction/desktop-workspace-services'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { IpcHandleListener } from '../lazy-ipc-handle-group'
import { getRuntimeRecipeContext } from './ephemeral-vm-recipe-context'
import { registerEphemeralVmRuntimeHandlers } from './ephemeral-vm-runtime-handlers'

vi.mock('electron', () => ({
  app: { getPath: () => userDataPath },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {}
}))
vi.mock('./ephemeral-vm-recipe-context', () => ({ getRuntimeRecipeContext: vi.fn() }))
vi.mock('../../ephemeral-vm/runtime-environment-release', () => ({
  releaseEphemeralVmRuntimeEnvironments: async () => {}
}))

let userDataPath: string

async function queueCleanupDuringSuspend() {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-vm-suspend-'))
  onTestFinished(() => {
    vi.restoreAllMocks()
    return removeTempDirs([userDataPath])
  })
  const workspaceId = 'repo::/workspace'
  const recipe = { id: 'dev', name: 'Dev', create: 'create', suspend: 'sleep', destroy: 'destroy' }
  const runtime = upsertEphemeralVmRuntime(userDataPath, {
    id: 'rt-1',
    recipeId: recipe.id,
    recipe,
    repoId: 'repo',
    workspaceId,
    status: 'running',
    cleanupStatus: 'not_started',
    createdAt: 1,
    updatedAt: 1,
    recipeResult: {
      schemaVersion: 1,
      connection: {
        type: 'ssh',
        projectRoot: '/workspace',
        target: { label: 'Dev', host: 'vm.example.invalid', port: 22, username: 'dev' }
      },
      userData: {}
    }
  })
  vi.mocked(getRuntimeRecipeContext).mockResolvedValue({ runtime, recipe, repoPath: userDataPath })
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const success = { ok: true, skipped: false, stdout: '', stderr: '', exitCode: 0, signal: null }
  vi.spyOn(ShellRecipeDriver.prototype, 'runSuspend').mockImplementation(async () => {
    started.resolve()
    await finish.promise
    return success
  })
  const destroy = vi.spyOn(ShellRecipeDriver.prototype, 'runDestroy').mockResolvedValue(success)

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recipe lookup is stubbed and the VM has no saved server.
  const store = {} as Store
  const host = new OrcaRuntimeService(null, undefined, {
    workspaceSleepPlatform: desktopWorkspaceSleepPlatform(store, () => userDataPath)
  })
  const handlers = new Map<string, IpcHandleListener>()
  registerEphemeralVmRuntimeHandlers(store, { handle: (key, fn) => handlers.set(key, fn) }, host)
  const suspending = host.suspendWorkspaceVm(workspaceId)
  await started.promise
  const invoke = (channel: string) =>
    handlers.get(channel)!(undefined as never, { runtimeId: runtime.id })
  const cleaning = invoke('ephemeralVm:cleanup')
  await setImmediate()
  return { workspaceId, suspending, finish, cleaning, invoke, destroy }
}

it('keeps a VM cleaned when Settings requests cleanup during suspend', async () => {
  const { workspaceId, suspending, finish, cleaning } = await queueCleanupDuringSuspend()
  finish.resolve()
  await Promise.all([suspending, cleaning])

  expect(listEphemeralVmRuntimes(userDataPath)).toMatchObject([
    { status: 'cleaned', cleanupStatus: 'succeeded' }
  ])
  expect(findWorkspaceEphemeralVmRuntime(userDataPath, workspaceId)).toBeUndefined()
})

it('stops a queued Settings cleanup before suspend finishes without destroying the VM', async () => {
  const { suspending, finish, cleaning, invoke, destroy } = await queueCleanupDuringSuspend()
  await invoke('ephemeralVm:stopCleanup')
  finish.resolve()
  const [, result] = await Promise.all([suspending, cleaning])

  expect(destroy).not.toHaveBeenCalled()
  expect(result).toMatchObject({ cleanupStatus: 'failed', cleanupLastErrorCode: 'cleanupStopped' })
  expect(listEphemeralVmRuntimes(userDataPath)).toMatchObject([
    { status: 'suspended', cleanupStatus: 'not_started' }
  ])
})
