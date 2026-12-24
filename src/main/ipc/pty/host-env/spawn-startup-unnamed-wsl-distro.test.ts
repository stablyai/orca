// A restored Home WSL shell names no distro before the distro list is known; it still lands in the default.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../../wsl/discovery/wsl-background-distro-gate'
import type * as DistroCatalog from '../../../wsl/discovery/distro-catalog'

vi.mock('../../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  getDefaultWslDistro: () => null
}))
vi.mock('../../../wsl/discovery/wsl-default-distro', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveWslDefaultDistro: async () => 'HomeDistro'
}))

import { resolvePtySpawnStartupTarget } from './spawn-startup-target'

const platform = process.platform

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

it("holds an unasked restore of a WSL shell naming no distro while wsl.exe's default is stopped", async () => {
  const resolveStartupCwd = vi.fn(() => undefined)
  await expect(
    resolvePtySpawnStartupTarget({
      worktreeId: undefined,
      cwd: undefined,
      sessionId: 'home-session',
      shellOverride: 'wsl.exe',
      projectRuntimeSource: { kind: 'sent', projectRuntime: undefined },
      preAdopted: false,
      getSettings: undefined,
      resolveStartupCwd,
      wslStartHold: { wslPassiveRestore: true, sessionId: 'home-session', isNewSession: false }
    })
  ).rejects.toThrow('terminal_held_wsl_distro_stopped:HomeDistro')
  expect(resolveStartupCwd).not.toHaveBeenCalled()
})
