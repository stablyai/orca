import { EventEmitter } from 'node:events'
import type { IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import type { Store } from '../persistence/loading-store/store'
import type { IpcHandleListener } from './lazy-ipc-handle-group'
import { registerNotebookHandlers } from './notebook'

const { resolveUserNamedRegularFile, startNotebookKernel } = vi.hoisted(() => ({
  resolveUserNamedRegularFile: vi.fn(),
  startNotebookKernel: vi.fn()
}))

vi.mock('electron', () => ({ ipcMain: {} }))
vi.mock('./filesystem/access/local-file-access-resolution', () => ({
  resolveUserNamedRegularFile,
  resolveDesktopAuthorizedPath: vi.fn()
}))
vi.mock('../notebook/notebook-kernel', () => ({ startNotebookKernel }))

describe('notebook:startKernel', () => {
  it('does not let a superseded start replace the newer kernel', async () => {
    const notebookPath = import.meta.filename
    const listeners = new Map<string, IpcHandleListener>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store only reaches the mocked path resolution.
    const store = {} as Store
    registerNotebookHandlers(store, {
      handle: (channel, listener) => listeners.set(channel, listener)
    })
    const sender = Object.assign(new EventEmitter(), {
      id: 1,
      isDestroyed: () => false,
      send: () => {}
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only the sender members the fake provides.
    const event = { sender } as unknown as IpcMainInvokeEvent
    let releaseOlderPath: (path: string) => void = () => {}
    resolveUserNamedRegularFile
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            releaseOlderPath = resolve
          })
      )
      .mockResolvedValue(notebookPath)
    const newer = { execute: vi.fn(), interrupt: vi.fn(), shutdown: vi.fn() }
    startNotebookKernel.mockReturnValue({
      kernel: newer,
      ready: Promise.resolve({ status: 'ready' }),
      exited: new Promise<void>(() => {})
    })
    const start = listeners.get('notebook:startKernel')

    const older = start?.(event, { filePath: notebookPath, python: '/envs/a/bin/python' })
    await expect(
      start?.(event, { filePath: notebookPath, python: '/envs/b/bin/python' })
    ).resolves.toEqual({ status: 'ready' })
    releaseOlderPath(notebookPath)

    await expect(older).resolves.toMatchObject({ status: 'failed' })
    expect(startNotebookKernel).toHaveBeenCalledTimes(1)
    expect(startNotebookKernel).toHaveBeenCalledWith(
      expect.objectContaining({ python: '/envs/b/bin/python' })
    )
    expect(newer.shutdown).not.toHaveBeenCalled()
  })
})
