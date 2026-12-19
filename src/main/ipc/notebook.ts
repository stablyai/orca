import { realpath } from 'node:fs/promises'
import { dirname } from 'node:path'
import { ipcMain, type WebContents } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import type { Store } from '../persistence/loading-store/store'
import {
  resolveDesktopAuthorizedPath,
  resolveUserNamedRegularFile
} from './filesystem/access/local-file-access-resolution'
import { createSenderScopedRequestCancellations } from './renderer-requests/sender-scoped-request-cancellation'
import { startNotebookKernel, type NotebookKernel } from '../notebook/notebook-kernel'
import { trackRunningNotebookKernel } from '../notebook/running-notebook-kernels'
import {
  createNotebookVenv,
  describePython,
  installIpykernel,
  listPythonEnvironments
} from '../notebook/python-environments'
import { notebookVenvParent } from '../../shared/editor/notebooks/notebook-venv-location'
import type {
  CreateVenvResult,
  KernelFrame,
  KernelFrameEvent,
  KernelStartResult,
  MissingNotebookPath,
  PythonEnvironment,
  PythonEnvironmentLookup
} from '../../shared/editor/notebooks/notebook-kernel-types'

/** Each renderer document's kernels, by session ID. */
const kernelsByOwner = new Map<WebContents, Map<string, NotebookKernel>>()
const startCancellations = createSenderScopedRequestCancellations()

// Renderer page teardown must also retire its notebook kernels.
function kernelsOf(owner: WebContents): Map<string, NotebookKernel> {
  let kernels = kernelsByOwner.get(owner)
  if (!kernels) {
    const owned = new Map<string, NotebookKernel>()
    const stopAll = (): void => {
      for (const kernel of owned.values()) {
        kernel.shutdown()
      }
      owned.clear()
    }
    owner.on('did-navigate', stopAll)
    owner.on('render-process-gone', stopAll)
    owner.once('destroyed', () => {
      stopAll()
      kernelsByOwner.delete(owner)
    })
    kernelsByOwner.set(owner, owned)
    kernels = owned
  }
  return kernels
}

async function resolveNotebookFile(
  filePath: string,
  store: Store,
  canonicalize = false
): Promise<string | MissingNotebookPath> {
  try {
    const authorized = await resolveUserNamedRegularFile(filePath, store)
    return canonicalize ? await realpath(authorized) : authorized
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { status: 'missing-notebook', filePath, detail: error.message }
    }
    throw error
  }
}

// Open notebook paths select cwd/venv; project paths canonicalize to their real file.
export function registerNotebookHandlers(store: Store, ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle(
    'notebook:listPythonEnvironments',
    async (
      _event,
      args: { filePath: string; rootPath: string | null; runWorkspaceInterpreters: boolean }
    ): Promise<PythonEnvironmentLookup> => {
      const file = await resolveNotebookFile(args.filePath, store)
      if (typeof file !== 'string') {
        return file
      }
      // Environment listing needs the same unresolved spelling as rootPath.
      return listPythonEnvironments(args.filePath, args.rootPath, {
        runWorkspaceInterpreters: args.runWorkspaceInterpreters === true
      })
    }
  )

  ipc.handle(
    'notebook:describePython',
    (_event, args: { path: string }): Promise<PythonEnvironment | null> => describePython(args.path)
  )

  ipc.handle(
    'notebook:startKernel',
    async (
      event,
      args: { kernelId: string; filePath: string; python: string }
    ): Promise<KernelStartResult> => {
      const { kernelId } = args
      const owner = event.sender
      if (owner.isDestroyed()) {
        return { status: 'cancelled' }
      }
      // Keyed by notebook so a superseded start cannot shut down or replace the newer kernel.
      const controller = startCancellations.begin(event, kernelId)
      if (!controller) {
        return { status: 'cancelled' }
      }
      try {
        // Use the real notebook folder so relative imports and data paths follow disk layout.
        const file = await resolveNotebookFile(args.filePath, store, true)
        if (controller.signal.aborted || owner.isDestroyed()) {
          return { status: 'cancelled' }
        }
        if (typeof file !== 'string') {
          return file
        }
        const cwd = dirname(file)
        const kernels = kernelsOf(owner)
        kernels.get(kernelId)?.shutdown()
        const sendFrame = (frame: KernelFrame): void => {
          if (!owner.isDestroyed()) {
            owner.send('notebook:kernelFrame', {
              kernelId,
              frame
            } satisfies KernelFrameEvent)
          }
        }
        const { kernel, ready, exited } = startNotebookKernel({
          python: args.python,
          cwd,
          onFrame: sendFrame
        })
        kernels.set(kernelId, kernel)
        trackRunningNotebookKernel({
          cwd,
          python: args.python,
          exited,
          shutdown: () => {
            kernel.shutdown()
            // A requested shutdown sends no exit frame; a superseded kernel must not mark its replacement dead.
            if (kernels.get(kernelId) === kernel) {
              sendFrame({ type: 'exit', detail: '' })
            }
          }
        })
        void exited.then(() => {
          if (kernels.get(kernelId) === kernel) {
            kernels.delete(kernelId)
          }
        })
        return await ready
      } finally {
        startCancellations.finish(event, kernelId, controller)
      }
    }
  )

  ipc.handle(
    'notebook:installIpykernel',
    (_event, args: { python: string }): Promise<{ ok: boolean; detail: string }> =>
      installIpykernel(args.python)
  )

  ipc.handle(
    'notebook:createVenv',
    async (
      _event,
      args: { filePath: string; rootPath: string | null; python: string }
    ): Promise<CreateVenvResult> => {
      await resolveUserNamedRegularFile(args.filePath, store)
      if (args.rootPath) {
        await resolveDesktopAuthorizedPath(args.rootPath, store)
      }
      return createNotebookVenv(args.python, notebookVenvParent(args.filePath, args.rootPath))
    }
  )

  ipc.handle('notebook:execute', (event, args: { kernelId: string; code: string }): void => {
    kernelsOf(event.sender).get(args.kernelId)?.execute(args.code)
  })

  ipc.handle('notebook:interrupt', (event, args: { kernelId: string }): void => {
    kernelsOf(event.sender).get(args.kernelId)?.interrupt()
  })

  ipc.handle('notebook:shutdownKernel', (event, args: { kernelId: string }): void => {
    const { kernelId } = args
    startCancellations.cancel(event, kernelId)
    const kernels = kernelsOf(event.sender)
    kernels.get(kernelId)?.shutdown()
    kernels.delete(kernelId)
  })
}
