import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleListener, IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { WslDistroStoppedError } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { registerFilesystemReadHandlers } from './filesystem-read-handlers'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('./filesystem-chunk-read-handler', () => ({ registerFilesystemChunkReadHandler: vi.fn() }))
vi.mock('../../../crash-reporting/breadcrumbs/crash-breadcrumb-store', () => ({
  recordCrashBreadcrumb: vi.fn()
}))
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guardWslUncPathAccess: vi.fn()
}))
vi.mock('../../../wsl/discovery/wsl-distro-registry-id', () => ({
  readWslDistroRegistrations: vi.fn(() =>
    Promise.resolve([{ id: 'id-1', distro: 'Debian', version: 2 }])
  )
}))
vi.mock('../../../wsl/discovery/distro-catalog', () => ({ forgetUnregisteredWslDistro: vi.fn() }))

const { guardWslUncPathAccess } = await import('../../../wsl/filesystem/wsl-unc-access-gate')

beforeEach(() => {
  vi.stubGlobal('process', { ...process, platform: 'win32' })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('reports a share read whose distro the registry no longer lists as not installed, not stopped', async () => {
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = { handle: (channel, listener) => handlers.set(channel, listener) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fs:readDir reads the store only on a path the guard refused here.
  const context = { store: {} } as FilesystemHandlerContext
  registerFilesystemReadHandlers(context, ipc)
  vi.mocked(guardWslUncPathAccess).mockRejectedValue(new WslDistroStoppedError('Ubuntu'))

  await expect(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fs:readDir never reads its event.
    handlers.get('fs:readDir')?.({} as IpcMainInvokeEvent, {
      dirPath: '\\\\wsl.localhost\\Ubuntu\\home\\u\\project'
    })
  ).rejects.toThrow("WSL distro 'Ubuntu' is not installed.")
})
