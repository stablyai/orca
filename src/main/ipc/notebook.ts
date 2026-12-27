import { realpath } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { WebContents } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { translateMain } from '../i18n/main-i18n'
import type { Store } from '../persistence/loading-store/store'
import {
  resolveDesktopAuthorizedPath,
  resolveUserNamedRegularFile
} from '../filesystem/access/local-file-access-resolution'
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
  PythonEnvironment,
  PythonEnvironments
} from '../../shared/editor/notebooks/notebook-kernel-types'

/** Each renderer document's kernels, by the notebook session's ID: the path changes on rename. */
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

// Open notebook paths select cwd/venv; project paths canonicalize to their real file.
export function registerNotebookHandlers(
  store: Store,
  ipc: IpcHandleRegistrar,
  options?: { isDisposed?: () => boolean }
): void {
  ipc.handle(
    'notebook:listPythonEnvironments',
    async (
      _event,
      args: { filePath: string; rootPath: string | null; runWorkspaceInterpreters: boolean }
    ): Promise<PythonEnvironments> => {
      await resolveUserNamedRegularFile(args.filePath, store)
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
      const closedBeforeStart = () => ({
        status: 'failed' as const,
        detail: translateMain(
          'editor.notebook.errors.closedBeforeKernelStart',
          'The notebook closed before its kernel started.'
        )
      })
      const { kernelId } = args
      const owner = event.sender
      if (owner.isDestroyed() || options?.isDisposed?.()) {
        return closedBeforeStart()
      }
      // Keyed by notebook so a superseded start cannot shut down or replace the newer kernel.
      const controller = startCancellations.begin(event, kernelId)
      if (!controller) {
        return closedBeforeStart()
      }
      try {
        // Use the real notebook folder so relative imports and data paths follow disk layout.
        const cwd = dirname(await realpath(await resolveUserNamedRegularFile(args.filePath, store)))
        if (controller.signal.aborted || owner.isDestroyed() || options?.isDisposed?.()) {
          return closedBeforeStart()
        }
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
    startCancellations.cancel(event, args.kernelId)
    const kernels = kernelsOf(event.sender)
    kernels.get(args.kernelId)?.shutdown()
    kernels.delete(args.kernelId)
  })
}
