import { toast } from 'sonner'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { translate } from '@/i18n/i18n'
import { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { getOwnerChangedMessage } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { showDownloadedFileToast } from '@/lib/files/download/downloaded-file-toast'
import { basename } from '@/lib/path'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { isHostFileOutsideWorkspaces } from '@/runtime/files/grants/runtime-terminal-artifact-read'
import { downloadRuntimeFileToClient } from '@/runtime/files/reads/runtime-file-default-app-open'
import { useAppStore } from '@/store/index'
import { editorViewPlacement } from '@/store/slices/editor/tabs/editor-view-placement'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { isEditorReloadEligible } from '../external-changes/reload-from-disk/editor-reload-tab-state'
import type { getEditorPanelRenderModel } from './editor-panel-render-model'

export function getEditorFileDownloadAction(
  file: OpenFile,
  readGrantId?: string
): (() => void) | undefined {
  const route = file.operationProvenance?.generation.route
  const environmentId = route ? route.runtimeEnvironmentId : file.runtimeEnvironmentId?.trim()
  // Download reads the same on-disk file as Reload, even for a dirty tab.
  if (
    !environmentId ||
    isPairedWebClientWindow() ||
    !isEditorReloadEligible(file) ||
    file.conflict?.kind === 'conflict-placeholder'
  ) {
    return undefined
  }

  if (!file.terminalArtifactGrantId && !readGrantId && isHostFileOutsideWorkspaces(file)) {
    return undefined
  }

  const download = async (): Promise<void> => {
    try {
      const operation = acquireEditorFileOperation(useAppStore.getState, file)
      const { target } = operation.context
      if (target.kind !== 'environment' || target.environmentId !== environmentId) {
        throw new Error(getOwnerChangedMessage())
      }
      const result = await downloadRuntimeFileToClient({
        target,
        worktreeId: file.worktreeId,
        filePath: file.filePath,
        relativePath: file.relativePath,
        // Saves renew the tab's grant. A read-only grant stays on the loaded content.
        terminalArtifactGrantId: operation.file.terminalArtifactGrantId ?? readGrantId,
        expectedEnvironmentPairingRevision: operation.provenance.generation.runtimePairingRevision
      })
      if (result && !result.canceled) {
        showDownloadedFileToast(result.destinationPath)
      }
    } catch (error) {
      toast.error(
        extractIpcErrorMessage(
          error,
          translate(
            'auto.components.editor.BinaryFileDefaultAppButton.downloadFailed',
            "Failed to download '{{value0}}'.",
            { value0: basename(file.filePath) }
          )
        )
      )
    }
  }
  return () => void download()
}

export function editorPanelFileActions(
  file: OpenFile,
  viewStateId: string | null,
  model: Pick<ReturnType<typeof getEditorPanelRenderModel>, 'openFileState' | 'resolvedLanguage'>
) {
  const handleOpenDiffTargetFile = (preferredMarkdownViewMode?: 'rich'): void => {
    if (!model.openFileState.canOpen) {
      return
    }
    const { openFile, setEditorViewMode, setMarkdownViewMode } = useAppStore.getState()
    const openedFileId = openFile(
      {
        filePath: file.filePath,
        relativePath: file.relativePath,
        worktreeId: file.worktreeId,
        runtimeEnvironmentId: file.runtimeEnvironmentId,
        language: detectLanguage(file.relativePath),
        mode: 'edit'
      },
      editorViewPlacement(useAppStore.getState(), file, viewStateId)
    )
    if (!preferredMarkdownViewMode) {
      return
    }
    const setView = (fileId: string) => {
      setEditorViewMode(fileId, 'edit')
      setMarkdownViewMode(fileId, preferredMarkdownViewMode)
    }
    if (typeof openedFileId === 'string') {
      setView(openedFileId)
    } else {
      void openedFileId.then((id) => {
        if (id) {
          setView(id)
        }
      })
    }
  }
  const handleOpenMarkdownPreview = (): void => {
    useAppStore.getState().openMarkdownPreview(
      {
        filePath: file.filePath,
        relativePath: file.relativePath,
        worktreeId: file.worktreeId,
        runtimeEnvironmentId: file.runtimeEnvironmentId,
        language: model.resolvedLanguage
      },
      {
        sourceFileId: file.id,
        ...editorViewPlacement(useAppStore.getState(), file, viewStateId)
      }
    )
  }
  return { handleOpenDiffTargetFile, handleOpenMarkdownPreview }
}
