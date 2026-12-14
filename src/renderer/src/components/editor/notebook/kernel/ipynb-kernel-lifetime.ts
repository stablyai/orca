import { waitForEditorPathMoves } from '@/components/editor/file-ownership/editor-path-move-inflight'
import { dirname } from '@/lib/path'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { AppState } from '@/store/types'
import type { KernelFrame } from '../../../../../../shared/editor/notebooks/notebook-kernel-types'
import { resolveNotebookExecutionHost } from './ipynb-execution-host'
import { registerNotebookKernelRename } from './ipynb-kernel-rename'
import {
  dropNotebookSession,
  notebookBindingForKernel,
  renameNotebookSession,
  store
} from './ipynb-kernel-store'

function isLocalNotebook(state: AppState, file: OpenFile): boolean {
  return (
    file.mode === 'edit' &&
    file.language === 'notebook' &&
    !file.runtimeEnvironmentId &&
    !file.externalSshTargetId &&
    !file.mirroredFromRuntimeSession &&
    resolveNotebookExecutionHost(state, file.worktreeId) === 'local'
  )
}

export function pendingNotebookPathMove(filePath: string): Promise<unknown> | undefined {
  const state = useAppStore.getState()
  const worktreeIds = new Set(
    state.openFiles
      .filter((file) => file.filePath === filePath && isLocalNotebook(state, file))
      .map((file) => file.worktreeId)
  )
  return waitForEditorPathMoves(worktreeIds, null, filePath)
}

export function observeNotebookKernels(
  receiveFrame: (filePath: string, frame: KernelFrame) => void,
  onClose: (kernelId: string) => void
): void {
  window.api.notebook.onKernelFrame(({ kernelId, frame }) => {
    const session = notebookBindingForKernel(kernelId)
    if (session) {
      receiveFrame(session.filePath, frame)
    }
  })
  registerNotebookKernelRename((state, rekeys) => {
    if (Object.keys(store.getState().sessions).length === 0) {
      return
    }
    for (const { oldFileId, oldFilePath, newFilePath, newLanguage } of rekeys) {
      // Moving to another folder can change the Python working directory.
      if (
        newLanguage !== 'notebook' ||
        oldFilePath === newFilePath ||
        dirname(oldFilePath) !== dirname(newFilePath)
      ) {
        continue
      }
      const file = state.openFiles.find((openFile) => openFile.id === oldFileId)
      if (file?.filePath === oldFilePath && isLocalNotebook(state, file)) {
        renameNotebookSession(oldFilePath, newFilePath)
      }
    }
  })
  useAppStore.subscribe((state, previous) => {
    if (state.openFiles === previous.openFiles) {
      return
    }
    for (const [filePath, session] of Object.entries(store.getState().sessions)) {
      if (
        !state.openFiles.some((file) => file.filePath === filePath && isLocalNotebook(state, file))
      ) {
        const { kernelId } = session.binding
        onClose(kernelId)
        dropNotebookSession(filePath)
        void window.api.notebook.shutdownKernel({ kernelId })
      }
    }
  })
}
