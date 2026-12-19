import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import type { Store } from '../persistence/loading-store/store'
import type { IpcHandleListener } from './lazy-ipc-handle-group'
import { shutdownNotebookKernelsUnder } from '../notebook/running-notebook-kernels'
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

function registerHandlers() {
  const listeners = new Map<string, IpcHandleListener>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store only reaches the mocked path resolution.
  const store = {} as Store
  registerNotebookHandlers(store, {
    handle: (channel, listener) => listeners.set(channel, listener)
  })
  const sender = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    send: vi.fn()
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only the sender members the fake provides.
  const event = { sender } as unknown as IpcMainInvokeEvent
  return { listeners, sender, event }
}

describe('notebook:startKernel', () => {
  it('does not let a superseded start replace the newer kernel', async () => {
    const notebookPath = import.meta.filename
    const { listeners, event } = registerHandlers()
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

    const older = start?.(event, {
      kernelId: 'kernel',
      filePath: notebookPath,
      python: '/envs/a/bin/python'
    })
    await expect(
      start?.(event, { kernelId: 'kernel', filePath: notebookPath, python: '/envs/b/bin/python' })
    ).resolves.toEqual({ status: 'ready' })
    releaseOlderPath(notebookPath)

    await expect(older).resolves.toEqual({ status: 'cancelled' })
    expect(startNotebookKernel).toHaveBeenCalledTimes(1)
    expect(startNotebookKernel).toHaveBeenCalledWith(
      expect.objectContaining({ python: '/envs/b/bin/python' })
    )
    expect(newer.shutdown).not.toHaveBeenCalled()
  })

  it('reports the missing notebook path before environment lookup or kernel launch', async () => {
    const filePath = join(tmpdir(), 'moved-notebook.ipynb')
    const { listeners, event } = registerHandlers()
    const missing = Object.assign(new Error('Notebook file is missing'), { code: 'ENOENT' })
    resolveUserNamedRegularFile.mockRejectedValueOnce(missing).mockRejectedValueOnce(missing)
    const result = { status: 'missing-notebook', filePath, detail: missing.message }

    await expect(
      listeners.get('notebook:listPythonEnvironments')?.(event, {
        filePath,
        rootPath: tmpdir(),
        runWorkspaceInterpreters: true
      })
    ).resolves.toEqual(result)
    await expect(
      listeners.get('notebook:startKernel')?.(event, {
        filePath,
        kernelId: 'kernel',
        python: 'python3'
      })
    ).resolves.toEqual(result)
  })

  it('lets a workspace removal stop the kernel and tells the window it is gone', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'orca-notebook-'))
    try {
      const notebookPath = join(workspace, 'a.ipynb')
      await writeFile(notebookPath, '{}')
      resolveUserNamedRegularFile.mockResolvedValue(notebookPath)
      const { listeners, sender, event } = registerHandlers()
      let exit: () => void = () => {}
      const kernel = {
        execute: vi.fn(),
        interrupt: vi.fn(),
        shutdown: vi.fn(() => exit())
      }
      startNotebookKernel.mockReturnValue({
        kernel,
        ready: Promise.resolve({ status: 'ready' }),
        exited: new Promise<void>((resolve) => {
          exit = resolve
        })
      })
      await listeners.get('notebook:startKernel')?.(event, {
        kernelId: 'kernel',
        filePath: notebookPath,
        python: 'python3'
      })

      await shutdownNotebookKernelsUnder(workspace)

      expect(kernel.shutdown).toHaveBeenCalledTimes(1)
      expect(sender.send).toHaveBeenCalledWith('notebook:kernelFrame', {
        kernelId: 'kernel',
        frame: { type: 'exit', detail: '' }
      })
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('does not mark the replacement kernel dead when removal stops the one it superseded', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-notebook-'))
    try {
      const notebookPath = join(base, 'a.ipynb')
      await writeFile(notebookPath, '{}')
      resolveUserNamedRegularFile.mockResolvedValue(notebookPath)
      const { listeners, sender, event } = registerHandlers()
      let exitOlder: () => void = () => {}
      const older = { execute: vi.fn(), interrupt: vi.fn(), shutdown: vi.fn() }
      const newer = { execute: vi.fn(), interrupt: vi.fn(), shutdown: vi.fn() }
      startNotebookKernel
        .mockReturnValueOnce({
          kernel: older,
          ready: Promise.resolve({ status: 'ready' }),
          exited: new Promise<void>((resolve) => {
            exitOlder = resolve
          })
        })
        .mockReturnValueOnce({
          kernel: newer,
          ready: Promise.resolve({ status: 'ready' }),
          exited: new Promise<void>(() => {})
        })
      const start = listeners.get('notebook:startKernel')
      const workspace = join(base, 'wt')
      await start?.(event, {
        kernelId: 'kernel',
        filePath: notebookPath,
        python: join(workspace, '.venv/bin/python')
      })
      await start?.(event, { kernelId: 'kernel', filePath: notebookPath, python: 'python3' })
      older.shutdown.mockImplementation(() => exitOlder())

      await shutdownNotebookKernelsUnder(workspace)

      expect(older.shutdown).toHaveBeenCalledTimes(2)
      expect(newer.shutdown).not.toHaveBeenCalled()
      expect(sender.send).not.toHaveBeenCalled()
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
})
