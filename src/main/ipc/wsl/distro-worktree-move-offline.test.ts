import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DistroWorktreeMovePlanDeps } from '../../wsl/filesystem/distro-worktree-move/distro-worktree-move-plan'

const FOLDER = '\\\\wsl.localhost\\Ubuntu\\home\\me\\one'
const restart = vi.hoisted(() => vi.fn())
const wake = vi.hoisted(() => vi.fn())
const remote = vi.hoisted(() => ({ isStopped: false }))

vi.mock('electron', () => ({
  app: { getPath: () => '/unused' },
  ipcMain: { handle: () => {}, removeHandler: () => {} }
}))
vi.mock('../../orca-profiles/profile-index-store', () => ({
  getOrcaProfileListState: () => ({ activeProfileId: 'default' })
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsAcceptNewWork: () => !remote.isStopped,
  wslHostsOptedIn: () => false
}))
vi.mock('./wsl-drive-unc-conversion-handlers', () => ({
  registerWslDriveUncConversionHandlers: () => {}
}))
vi.mock('./wsl-move-driver-wiring', () => ({ createWslMoveDriverDeps: () => ({}) }))
vi.mock('./restart-to-finish-move', () => ({ restartToFinishMove: restart }))
vi.mock('../../git/worktrees/removal/worktree-git-file-link', () => ({
  checkWorktreeFolder: async () => 'readable'
}))
vi.mock('../../wsl/filesystem/wsl-unc-access-gate', async () => {
  const { assertWslBridgePathOnline } = await import('../../wsl/host-lifecycle/wsl-bridge-offline')
  return {
    assertWslUncPathRunning: async (path: string) => assertWslBridgePathOnline(path),
    guardWslUncPathAccess: async (path: string, _access: unknown, options: unknown) => {
      assertWslBridgePathOnline(path)
      wake(path, options)
    }
  }
})
vi.mock('../../workspaces/execution-host/local-project-runtime-resolution', () => ({
  resolveLocalProjectRuntimeForProject: () => ({
    status: 'resolved',
    runtime: { kind: 'wsl', distro: 'Ubuntu' }
  })
}))
vi.mock('../../wsl/filesystem/distro-worktree-move/distro-worktree-move-plan', () => ({
  planDistroWorktreeMoves: (deps: DistroWorktreeMovePlanDeps) =>
    deps.checkDistroFolder('Ubuntu', '/home/me/one')
}))
vi.mock('../../wsl/filesystem/distro-worktree-move/distro-worktree-move-start', () => ({
  startDistroWorktreeMove: async (deps: {
    plan: DistroWorktreeMovePlanDeps
    restart: () => void
  }) => {
    const folder = await deps.plan.checkDistroFolder('Ubuntu', '/home/me/one')
    deps.restart()
    return folder
  }
}))

import {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  setWslBridgeOfflineProjectRoots,
  wslBridgeOfflineDistroOfPath
} from '../../wsl/host-lifecycle/wsl-bridge-offline'
import { wslMoveMainPorts } from './wsl-move-main-ports'
import { registerWslDriveProjectHandlers } from './wsl-drive-project-handlers'

const platform = process.platform
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  noteWslBridgeOffline(true)
  setWslBridgeOfflineProjectRoots(() => [{ path: FOLDER, driveProject: true }])
})
afterEach(() => {
  wake.mockReset()
  restart.mockReset()
  remote.isStopped = false
  resetWslBridgeOfflineForTests()
  Object.defineProperty(process, 'platform', { value: platform })
})

it('checks and moves worktrees that are offline, and quits without that access', async () => {
  const handle = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only the settings here.
  const store = { getSettings: () => ({}) } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only mocked parts take the runtime.
  registerWslDriveProjectHandlers(store, {} as never, { handle }, wslMoveMainPorts())
  const call = (name: string, args: unknown) =>
    handle.mock.calls.find(([channel]) => channel === name)?.[1]({}, args)
  let offlineAtQuit: string | null = null
  restart.mockImplementation(() => (offlineAtQuit = wslBridgeOfflineDistroOfPath(FOLDER)))

  await expect(call('wslDriveProject:checkWorktreeMoves', { projectId: 'p' })).resolves.toBe(
    'readable'
  )
  await expect(
    call('wslDriveProject:moveWorktrees', { projectId: 'p', worktrees: [] })
  ).resolves.toBe('readable')
  expect(offlineAtQuit).toBe('Ubuntu')
})

it('starts the distro only for a click on Start, never for a check of its own', async () => {
  const handle = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these two here.
  const store = { getSettings: () => ({}), getProjects: () => [{ id: 'p' }] } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only mocked parts take the runtime.
  registerWslDriveProjectHandlers(store, {} as never, { handle }, wslMoveMainPorts())
  const check = (args: object) =>
    handle.mock.calls.find(([channel]) => channel === 'wslDriveProject:checkWorktreeMoves')?.[1](
      {},
      { projectId: 'p', ...args }
    )

  await check({})
  await check({ startDistro: false })
  expect(wake).not.toHaveBeenCalled()

  await check({ startDistro: true })
  expect(wake.mock.calls).toEqual([['\\\\wsl.localhost\\Ubuntu\\', { wake: true }]])
})

it('refuses the check, Start and the move under a remote stop', async () => {
  remote.isStopped = true
  const handle = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refused before anything else is read.
  const store = { getSettings: () => ({}), getProjects: () => [{ id: 'p' }] } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refused before the runtime is used.
  registerWslDriveProjectHandlers(store, {} as never, { handle }, wslMoveMainPorts())
  const call = async (name: string, args: object) =>
    handle.mock.calls.find(([channel]) => channel === name)?.[1]({}, { projectId: 'p', ...args })
  const refused = 'wsl_drive_project_unavailable'

  await expect(call('wslDriveProject:checkWorktreeMoves', {})).rejects.toThrow(refused)
  await expect(call('wslDriveProject:checkWorktreeMoves', { startDistro: true })).rejects.toThrow(
    refused
  )
  await expect(call('wslDriveProject:moveWorktrees', { worktrees: [] })).rejects.toThrow(refused)
  expect(wake).not.toHaveBeenCalled()
  expect(restart).not.toHaveBeenCalled()
})
