import { expect, it, vi } from 'vitest'

const resumePausedWorkspaces = vi.hoisted(() => vi.fn())
const runningDistros = vi.hoisted(() => new Set<string>())

vi.mock('electron', () => ({
  app: { getPath: () => '/unused' },
  ipcMain: { handle: () => {}, removeHandler: () => {} }
}))
vi.mock('../../orca-profiles/profile-index-store', () => ({
  getOrcaProfileListState: () => ({ activeProfileId: 'default' })
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsGateOpen: () => true,
  wslHostsOptedIn: () => true
}))
vi.mock('../../wsl/discovery/wsl-background-distro-gate', () => ({
  isWslDistroRunningForBackgroundWork: async (distro: string) => runningDistros.has(distro)
}))
vi.mock('./wsl-move-driver-wiring', () => ({
  createWslMoveDriverDeps: () => ({ resumePausedWorkspaces })
}))
vi.mock('../../wsl/filesystem/wsl-drive-unc-conversion-run', () => ({
  startWslDriveUncConversion: async () => {
    throw new Error('conversion_failed')
  }
}))

import { wslMoveMainPorts } from './wsl-move-main-ports'
import { registerWslDriveUncConversionHandlers } from './wsl-drive-unc-conversion-handlers'

it('leaves second windows waiting for the user when a failed conversion finds the distro stopped', async () => {
  const platform = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    const handle = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only the settings here.
    const store = { getSettings: () => ({}) } as never
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the mocked driver deps take the runtime.
    const runtime = {} as never
    registerWslDriveUncConversionHandlers(store, runtime, { handle }, wslMoveMainPorts())
    const convert = handle.mock.calls.find(([channel]) => channel === 'wslDriveUnc:convert')?.[1]
    const request = { distro: 'Ubuntu', repoIds: ['repo-1'], folderWorkspaceIds: [] }

    await expect(convert({}, request)).rejects.toThrow('conversion_failed')
    runningDistros.add('Ubuntu')
    await expect(convert({}, request)).rejects.toThrow('conversion_failed')

    expect(resumePausedWorkspaces.mock.calls).toEqual([['user-input'], ['now']])
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
  }
})
