import { expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleListener, IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { confirmUnregisteredWslDistro } from '../../wsl/discovery/wsl-distro-registration-check'
import { WSL_CONFIRM_UNREGISTERED_DISTRO_CHANNEL } from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-installed-refusal'
import { registerWslDistroUnregisteredHandler } from './wsl-distro-unregistered-handler'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../../wsl/discovery/wsl-distro-registration-check', () => ({
  confirmUnregisteredWslDistro: vi.fn(() => Promise.resolve(true))
}))

it("answers a window's report only through main's registry confirmation", async () => {
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = { handle: (channel, listener) => handlers.set(channel, listener) }
  registerWslDistroUnregisteredHandler(ipc)
  const invoke = handlers.get(WSL_CONFIRM_UNREGISTERED_DISTRO_CHANNEL)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler never reads its event.
  const event = {} as IpcMainInvokeEvent
  expect(await invoke?.(event, 'Ubuntu')).toBe(true)
  expect(confirmUnregisteredWslDistro).toHaveBeenCalledWith('Ubuntu')
  expect(await invoke?.(event, 42)).toBe(false)
  expect(confirmUnregisteredWslDistro).toHaveBeenCalledTimes(1)
})
