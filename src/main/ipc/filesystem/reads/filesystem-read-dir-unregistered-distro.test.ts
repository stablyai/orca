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
vi.mock('../../preflight/preflight-wsl-refusal-retry', () => ({
  broadcastWhenRefusedWslDistroRuns: vi.fn()
}))

const { guardWslUncPathAccess } = await import('../../../wsl/filesystem/wsl-unc-access-gate')
const { broadcastWhenRefusedWslDistroRuns } =
  await import('../../preflight/preflight-wsl-refusal-retry')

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
  // A distro that is gone will never run: nothing waits to re-ask.
  expect(broadcastWhenRefusedWslDistroRuns).not.toHaveBeenCalled()
})

it('asks to hear when a distro that refused the read as stopped runs, so the explorer relists', async () => {
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = { handle: (channel, listener) => handlers.set(channel, listener) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fs:readDir reads the store only on a path the guard refused here.
  const context = { store: {} } as FilesystemHandlerContext
  registerFilesystemReadHandlers(context, ipc)
  const refusal = new WslDistroStoppedError('Debian')
  vi.mocked(guardWslUncPathAccess).mockRejectedValue(refusal)

  await expect(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fs:readDir never reads its event.
    handlers.get('fs:readDir')?.({} as IpcMainInvokeEvent, {
      dirPath: '\\\\wsl.localhost\\Debian\\home\\u\\project'
    })
  ).rejects.toBe(refusal)
  expect(broadcastWhenRefusedWslDistroRuns).toHaveBeenCalledWith(
    refusal,
    expect.objectContaining({ key: 'fs-read' })
  )
})
